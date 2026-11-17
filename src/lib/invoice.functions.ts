import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { haccpSchema, type Finding } from "@/lib/haccp";
import { geminiJson, GeminiError, type GeminiPart } from "@/lib/gemini";

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"];
const PDF_TYPE = "application/pdf";

const uploadSchema = z.object({
  fileName: z.string().min(1).max(255),
  contentType: z.string().min(1),
  fileBase64: z.string().min(1),
});

export type InvoiceUploadInput = z.input<typeof uploadSchema>;

async function sha256Hex(bytes: Uint8Array) {
  const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Guarda o ficheiro (imagem ou PDF) e cria a fatura em rascunho.
 * Se o mesmo ficheiro já tiver sido carregado (e não anulado), devolve essa fatura.
 */
export const uploadInvoice = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: InvoiceUploadInput) => uploadSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { supabase } = context;

    const { data: staff } = await supabase.from("staff").select("id").eq("auth_user_id", context.userId).maybeSingle();
    if (!staff) throw new Error("Funcionário não encontrado");

    const fileBytes = Buffer.from(data.fileBase64, "base64");
    if (fileBytes.length > MAX_FILE_BYTES) throw new Error("Ficheiro demasiado grande (máx. 10 MB)");
    if (![...IMAGE_TYPES, PDF_TYPE].includes(data.contentType)) {
      throw new Error("Tipo de ficheiro não suportado (use PDF, PNG, JPEG ou WebP)");
    }

    const hash = await sha256Hex(fileBytes);
    const { data: same } = await supabase
      .from("invoices")
      .select("id, file_name, status")
      .eq("file_sha256", hash)
      .neq("status", "anulada")
      .limit(1)
      .maybeSingle();
    if (same) {
      return { ok: true as const, invoiceId: same.id, duplicateFile: { fileName: same.file_name, status: same.status } };
    }

    const ext = data.contentType === PDF_TYPE ? "pdf" : data.contentType.split("/")[1];
    const path = `${crypto.randomUUID()}.${ext}`;
    const { error: upError } = await supabase.storage.from("invoices").upload(path, fileBytes, {
      contentType: data.contentType,
      upsert: false,
    });
    if (upError) throw new Error(`Não foi possível guardar o ficheiro: ${upError.message}`);

    const { data: invoice, error } = await supabase
      .from("invoices")
      .insert({
        file_name: data.fileName,
        file_path: path,
        file_sha256: hash,
        created_by_staff_id: staff.id,
        status: "rascunho",
      })
      .select("id")
      .single();
    if (error) throw new Error(error.message);

    return { ok: true as const, invoiceId: invoice.id, duplicateFile: null };
  });

const extractionSchema = z.object({
  invoiceId: z.string().uuid(),
  /** Páginas do PDF convertidas em JPEG no aparelho (plano B, se a IA não aceitar o PDF). */
  pageImages: z.array(z.string().min(1).max(6_000_000)).max(6).optional(),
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

const EXTRACTION_PROMPT = `Extrai os dados estruturados desta fatura portuguesa (pode ter várias páginas).
Responde APENAS com JSON válido com esta estrutura:
{ "supplier_name": string|null, "supplier_nif": string|null, "invoice_number": string|null,
  "invoice_date": string|null (YYYY-MM-DD), "total_amount": number|null,
  "items": [{ "description": string, "quantity": number, "unit": string|null, "unit_price": number|null,
              "total_price": number|null, "lot": string|null, "expiry_date": string|null (YYYY-MM-DD) }] }
Regras: o fornecedor é quem emite a fatura (não o cliente). O NIF do fornecedor tem 9 dígitos.
Usa ponto como separador decimal. Preço unitário sem IVA. Não incluas linhas de portes, descontos ou totais.
Usa null quando não conseguires ler um valor.`;

export type ExtractInvoiceResult =
  | {
      ok: true;
      invoiceId: string;
      itemCount: number;
      supplierMatched: boolean;
      duplicateOf: { id: string; status: string; invoiceNumber: string | null; fileName: string } | null;
    }
  | { ok: false; needsPageImages: true; reason: string };

/** Lê a fatura com IA (Gemini) e grava cabeçalho e linhas numa só transação. */
export const extractInvoice = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: z.input<typeof extractionSchema>) => extractionSchema.parse(input))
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

    let files: GeminiPart[];
    const isPdf = invoice.file_path.toLowerCase().endsWith(".pdf");
    if (data.pageImages?.length) {
      files = data.pageImages.map((b64) => ({ mimeType: "image/jpeg", base64: b64 }));
    } else {
      const { data: fileData, error: dlError } = await supabase.storage.from("invoices").download(invoice.file_path);
      if (dlError || !fileData) throw new Error("Não foi possível ler o ficheiro da fatura");
      const b64 = Buffer.from(new Uint8Array(await fileData.arrayBuffer())).toString("base64");
      const mimeType = isPdf ? PDF_TYPE : fileData.type && fileData.type !== "application/octet-stream" ? fileData.type : "image/jpeg";
      files = [{ mimeType, base64: b64 }];
    }

    let parsed: z.infer<typeof extractedInvoiceSchema>;
    try {
      const raw = await geminiJson({ system: EXTRACTION_PROMPT, prompt: "Extrai os dados desta fatura.", files });
      parsed = extractedInvoiceSchema.parse(raw);
    } catch (e) {
      console.error("Extração falhou", e);
      // Plano B: o PDF não foi aceite/compreendido — o aparelho converte as páginas em imagens.
      const configError = e instanceof GeminiError && e.message.includes("GEMINI_API_KEY");
      if (isPdf && !data.pageImages?.length && !configError) {
        return { ok: false, needsPageImages: true, reason: e instanceof Error ? e.message : String(e) };
      }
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
      ...(data.haccp ? { _haccp: data.haccp } : {}),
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
