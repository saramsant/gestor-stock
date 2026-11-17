import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { haccpForDb, haccpSchema, type Finding } from "@/lib/haccp";
import { geminiJson, GeminiError } from "@/lib/gemini";
import { parseAtQr, type AtQrData } from "@/lib/at-qr";

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"];

const createSchema = z
  .object({
    /** Fotografia da fatura (opcional se houver QR). */
    file: z
      .object({
        fileName: z.string().min(1).max(255),
        contentType: z.string().min(1),
        fileBase64: z.string().min(1),
      })
      .nullable()
      .optional(),
    /** Texto do código QR da AT, lido pela câmara ou na fotografia. */
    qrRaw: z.string().trim().min(3).max(2000).nullable().optional(),
  })
  .refine((d) => d.file || d.qrRaw, { message: "Leia o código QR ou carregue uma fotografia da fatura" });

export type CreateInvoiceInput = z.input<typeof createSchema>;

async function sha256Hex(bytes: Uint8Array) {
  const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export type CreateInvoiceResult = {
  ok: true;
  invoiceId: string;
  /** Há uma fotografia nova para a IA ler as linhas. */
  shouldExtract: boolean;
  /** A fatura já existia (mesmo ficheiro ou mesmo QR). */
  existing: { status: string; fileName: string; reason: "ficheiro" | "qr" } | null;
};

/**
 * Cria a fatura em rascunho a partir do QR da AT e/ou de uma fotografia.
 * O mesmo ficheiro ou o mesmo QR lidos duas vezes abrem a fatura que já existe.
 */
export const createInvoice = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: CreateInvoiceInput) => createSchema.parse(input))
  .handler(async ({ data, context }): Promise<CreateInvoiceResult> => {
    const { supabase } = context;

    let qr: AtQrData | null = null;
    if (data.qrRaw) {
      qr = parseAtQr(data.qrRaw);
      if (!qr) throw new Error("O código lido não é um QR da AT");
    }

    let path: string | null = null;
    let hash: string | null = null;
    if (data.file) {
      const bytes = Buffer.from(data.file.fileBase64, "base64");
      if (bytes.length > MAX_FILE_BYTES) throw new Error("Fotografia demasiado grande (máx. 10 MB)");
      if (!IMAGE_TYPES.includes(data.file.contentType)) throw new Error("Use uma fotografia (JPEG, PNG ou WebP)");
      hash = await sha256Hex(bytes);
      const { data: same } = await supabase
        .from("invoices")
        .select("id, file_name, status")
        .eq("file_sha256", hash)
        .neq("status", "anulada")
        .limit(1)
        .maybeSingle();
      if (same) {
        return { ok: true, invoiceId: same.id, shouldExtract: false, existing: { status: same.status, fileName: same.file_name, reason: "ficheiro" } };
      }
      path = `${crypto.randomUUID()}.${data.file.contentType.split("/")[1]}`;
      const { error: upError } = await supabase.storage.from("invoices").upload(path, bytes, {
        contentType: data.file.contentType,
        upsert: false,
      });
      if (upError) throw new Error(`Não foi possível guardar a fotografia: ${upError.message}`);
    }

    const fileName = data.file?.fileName ?? `QR ${qr?.number ?? "fatura"}`;
    const { data: res, error } = await supabase.rpc("create_invoice_draft", {
      _file_name: fileName,
      ...(path && hash ? { _file_path: path, _file_sha256: hash } : {}),
      ...(qr && data.qrRaw ? { _qr_raw: data.qrRaw, _qr: JSON.parse(JSON.stringify(qr)) } : {}),
    });
    if (error) {
      if (path) await supabase.storage.from("invoices").remove([path]);
      throw new Error(error.message);
    }
    const r = res as unknown as {
      invoiceId: string;
      created: boolean;
      attached: boolean;
      duplicate: { status: string; invoiceNumber: string | null; fileName: string } | null;
    };
    // Fatura já existente e esta fotografia não lhe foi associada: apagar o ficheiro órfão.
    if (path && !r.created && !r.attached) await supabase.storage.from("invoices").remove([path]);

    return {
      ok: true,
      invoiceId: r.invoiceId,
      shouldExtract: !!path && (r.created || r.attached),
      existing: r.duplicate ? { status: r.duplicate.status, fileName: r.duplicate.fileName, reason: "qr" } : null,
    };
  });

const extractionSchema = z.object({
  invoiceId: z.string().uuid(),
});

const num = z.preprocess((v) => {
  if (typeof v === "string") {
    const n = Number(v.replace(/\s/g, "").replace(",", "."));
    return Number.isFinite(n) ? n : null;
  }
  return v;
}, z.number().nonnegative().nullable().optional());

const str = z.preprocess((v) => (v == null ? null : String(v)), z.string().nullable().optional());

const extractedInvoiceSchema = z.object({
  supplier_name: str,
  supplier_nif: str,
  invoice_number: str,
  invoice_date: str,
  total_amount: num,
  items: z
    .array(
      z.object({
        description: z.preprocess((v) => (v == null ? "" : String(v)), z.string()),
        quantity: num,
        unit: str,
        unit_price: num,
        total_price: num,
        lot: str,
        expiry_date: str,
      }),
    )
    .nullable()
    .optional(),
});

const EXTRACTION_PROMPT = `Extrai os dados estruturados desta fotografia de uma fatura portuguesa.
Responde APENAS com JSON válido com esta estrutura:
{ "supplier_name": string|null, "supplier_nif": string|null, "invoice_number": string|null,
  "invoice_date": string|null (YYYY-MM-DD), "total_amount": number|null,
  "items": [{ "description": string, "quantity": number, "unit": string|null, "unit_price": number|null,
              "total_price": number|null, "lot": string|null, "expiry_date": string|null (YYYY-MM-DD) }] }
Regras: o fornecedor é quem emite a fatura (não o cliente). O NIF do fornecedor tem 9 dígitos.
Usa ponto como separador decimal. Preço unitário sem IVA. Não incluas linhas de portes, descontos ou totais.
Atenção às linhas de produtos: são o mais importante. Uma linha por produto, com quantidade e unidade tal como na fatura.
Usa null quando não conseguires ler um valor.`;

export type ExtractInvoiceResult =
  | {
      ok: true;
      invoiceId: string;
      itemCount: number;
      supplierMatched: boolean;
      duplicateOf: { id: string; status: string; invoiceNumber: string | null; fileName: string } | null;
    };

/**
 * Lê a fotografia da fatura com IA (Gemini) e grava as linhas numa só transação.
 * Se a fatura tiver QR da AT, o cabeçalho oficial (NIF, n.º, data, total) vem do QR.
 */
export const extractInvoice = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { invoiceId: string }) => extractionSchema.parse(input))
  .handler(async ({ data, context }): Promise<ExtractInvoiceResult> => {
    const { supabase } = context;

    const { data: invoice, error } = await supabase
      .from("invoices")
      .select("id, file_path, file_name, status")
      .eq("id", data.invoiceId)
      .single();
    if (error || !invoice) throw new Error("Fatura não encontrada");
    if (invoice.status !== "rascunho") throw new Error("Só é possível extrair dados de faturas em rascunho");
    if (!invoice.file_path) throw new Error("Fatura sem ficheiro");

    if (invoice.file_path.toLowerCase().endsWith(".pdf")) throw new Error("PDF não é suportado — use uma fotografia");

    const { data: fileData, error: dlError } = await supabase.storage.from("invoices").download(invoice.file_path);
    if (dlError || !fileData) throw new Error("Não foi possível ler a fotografia da fatura");
    const base64 = Buffer.from(new Uint8Array(await fileData.arrayBuffer())).toString("base64");
    const mimeType = fileData.type && fileData.type.startsWith("image/") ? fileData.type : "image/jpeg";

    let parsed: z.infer<typeof extractedInvoiceSchema>;
    try {
      const raw = await geminiJson({ system: EXTRACTION_PROMPT, prompt: "Extrai os dados desta fatura.", files: [{ mimeType, base64 }] });
      parsed = extractedInvoiceSchema.parse(raw);
    } catch (e) {
      console.error("Extração falhou", e);
      throw new Error(e instanceof GeminiError ? e.message : "Não foi possível interpretar a resposta da IA");
    }

    const { data: res, error: rpcError } = await supabase.rpc("apply_invoice_extraction", {
      _invoice_id: invoice.id,
      _data: JSON.parse(JSON.stringify(parsed)),
    });
    if (rpcError) throw new Error(rpcError.message);
    const r = res as unknown as {
      itemCount: number;
      supplierId: string | null;
      duplicateOf: { id: string; status: string; invoiceNumber: string | null; fileName: string } | null;
    };
    return { ok: true, invoiceId: invoice.id, itemCount: r.itemCount, supplierMatched: !!r.supplierId, duplicateOf: r.duplicateOf };
  });

const confirmSchema = z.object({
  invoiceId: z.string().uuid(),
  supplierId: z.string().uuid().nullable().optional(),
  /** Fornecedor novo (criado na confirmação, ou reutilizado se já existir com o mesmo NIF). */
  newSupplier: z
    .object({ name: z.string().trim().min(1).max(200), nif: z.string().trim().max(20).nullable().optional() })
    .nullable()
    .optional(),
  invoiceNumber: z.string().trim().max(100).nullable().optional(),
  invoiceDate: z.string().nullable().optional(),
  totalAmount: z.number().nonnegative().nullable().optional(),
  items: z.array(
    z.object({
      itemId: z.string().uuid(),
      productId: z.string().uuid().nullable().optional(),
      description: z.string().min(1).max(255),
      quantity: z.number().positive().max(100000),
      unit: z.string().min(1).max(40),
      unitPrice: z.number().nonnegative().max(1000000).nullable().optional(),
      totalPrice: z.number().nonnegative().max(1000000).nullable().optional(),
      lot: z.string().trim().max(60).nullable().optional(),
      expiryDate: z.string().nullable().optional(),
      status: z.enum(["pendente", "ignorado", "confirmado"]),
    }),
  ),
  haccp: haccpSchema.nullable().optional(),
});

export type ConfirmInvoiceInput = z.input<typeof confirmSchema>;

/**
 * Confirma a fatura: cabeçalho, linhas, entradas de stock e receções HACCP
 * numa só transação (função `confirm_invoice`). Se algo falhar, nada fica gravado.
 */
export const confirmInvoice = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: ConfirmInvoiceInput) => confirmSchema.parse(input))
  .handler(async ({ data, context }) => {
    const haccp = data.haccp ? await haccpForDb(context.supabase, data.haccp) : null;
    const { data: res, error } = await context.supabase.rpc("confirm_invoice", {
      _invoice_id: data.invoiceId,
      _header: {
        supplierId: data.supplierId ?? null,
        newSupplier: data.supplierId || !data.newSupplier ? null : { name: data.newSupplier.name, nif: data.newSupplier.nif ?? null },
        invoiceNumber: data.invoiceNumber ?? null,
        invoiceDate: data.invoiceDate ?? null,
        totalAmount: data.totalAmount ?? null,
      },
      _items: data.items.map((it) => ({
        itemId: it.itemId,
        productId: it.productId ?? null,
        description: it.description,
        quantity: it.quantity,
        unit: it.unit,
        unitPrice: it.unitPrice ?? null,
        totalPrice: it.totalPrice ?? null,
        lot: it.lot ?? null,
        expiryDate: it.expiryDate ?? null,
        status: it.status,
      })),
      ...(haccp ? { _haccp: haccp } : {}),
    });
    if (error) throw new Error(error.message);
    const r = res as unknown as { movementCount: number; findings: Finding[]; supplierCreated: boolean };
    return { ok: true as const, movementCount: r.movementCount, findings: r.findings, supplierCreated: r.supplierCreated };
  });

const cancelSchema = z.object({
  invoiceId: z.string().uuid(),
  reason: z.string().trim().max(300).nullable().optional(),
});

/**
 * Anula uma fatura. Não apaga nada: cria movimentos de estorno das entradas
 * (função `cancel_invoice`, transacional, só para responsáveis) e mantém os
 * registos HACCP.
 */
export const cancelInvoice = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: z.input<typeof cancelSchema>) => cancelSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { data: reversed, error } = await context.supabase.rpc(
      "cancel_invoice",
      data.reason ? { _invoice_id: data.invoiceId, _reason: data.reason } : { _invoice_id: data.invoiceId },
    );
    if (error) throw new Error(error.message);
    return { ok: true as const, reversed: reversed ?? 0 };
  });
