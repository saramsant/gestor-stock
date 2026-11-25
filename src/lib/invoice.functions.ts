import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { haccpForDb, haccpSchema, type Finding } from "@/lib/haccp";
import { readInvoiceWithClaude } from "@/lib/invoice-ai";
import { parseAtQr, type AtQrData } from "@/lib/at-qr";
import { isoDateSchema } from "@/lib/validation";

const MAX_FILE_BYTES = 10 * 1024 * 1024;

/** Leituras pelo Claude (decisão da Fase R2): no máximo 3 por fatura e 30 por hora no total. */
const CLAUDE_READS_PER_INVOICE = 3;
const CLAUDE_READS_PER_HOUR = 30;
/** Faturas criadas por funcionário e por hora. */
const INVOICES_PER_HOUR = 60;

async function assertResponsavel(context: {
  supabase: {
    rpc: (
      fn: "has_role",
      args: { _user_id: string; _role: "responsavel" },
    ) => PromiseLike<{ data: boolean | null }>;
  };
  userId: string;
}) {
  const { data } = await context.supabase.rpc("has_role", {
    _user_id: context.userId,
    _role: "responsavel",
  });
  if (!data) throw new Error("Sem permissão");
}
const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"];
const PDF_TYPE = "application/pdf";
const EXT_MIME: Record<string, string> = {
  pdf: PDF_TYPE,
  png: "image/png",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  webp: "image/webp",
};

const createSchema = z
  .object({
    /** PDF ou fotografia da fatura (opcional se houver QR). */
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
  .refine((d) => d.file || d.qrRaw, {
    message: "Leia o código QR ou carregue o PDF/fotografia da fatura",
  });

export type CreateInvoiceInput = z.input<typeof createSchema>;

async function sha256Hex(bytes: Uint8Array) {
  const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export type CreateInvoiceResult = {
  ok: true;
  invoiceId: string;
  /** Há um ficheiro novo (PDF ou foto) para o Claude ler as linhas. */
  shouldExtract: boolean;
  /** A fatura já existia (mesmo ficheiro ou mesmo QR). */
  existing: { status: string; fileName: string; reason: "ficheiro" | "qr" } | null;
};

/**
 * Cria a fatura em rascunho a partir do QR da AT e/ou de um ficheiro (PDF ou fotografia).
 * O mesmo ficheiro ou o mesmo QR lidos duas vezes abrem a fatura que já existe.
 */
export const createInvoice = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: CreateInvoiceInput) => createSchema.parse(input))
  .handler(async ({ data, context }): Promise<CreateInvoiceResult> => {
    const { supabase } = context;
    await assertResponsavel(context);
    const { enforceRateLimit, HOUR } = await import("@/lib/server/rate-limit");
    await enforceRateLimit(
      `invoice:create:${context.userId}`,
      INVOICES_PER_HOUR,
      HOUR,
      "Foram carregadas muitas faturas na última hora. Tente mais tarde.",
    );

    let qr: AtQrData | null = null;
    if (data.qrRaw) {
      qr = parseAtQr(data.qrRaw);
      if (!qr) throw new Error("O código lido não é um QR da AT");
    }

    let path: string | null = null;
    let hash: string | null = null;
    if (data.file) {
      const bytes = Buffer.from(data.file.fileBase64, "base64");
      if (bytes.length > MAX_FILE_BYTES) throw new Error("Ficheiro demasiado grande (máx. 10 MB)");
      if (![...IMAGE_TYPES, PDF_TYPE].includes(data.file.contentType))
        throw new Error("Use um PDF ou uma fotografia (JPEG, PNG ou WebP)");
      if (
        data.file.contentType === PDF_TYPE &&
        !bytes.subarray(0, 5).toString("latin1").startsWith("%PDF")
      ) {
        throw new Error("O ficheiro não é um PDF válido");
      }
      hash = await sha256Hex(bytes);
      const { data: same } = await supabase
        .from("invoices")
        .select("id, file_name, status")
        .eq("file_sha256", hash)
        .neq("status", "anulada")
        .limit(1)
        .maybeSingle();
      if (same) {
        return {
          ok: true,
          invoiceId: same.id,
          shouldExtract: false,
          existing: { status: same.status, fileName: same.file_name, reason: "ficheiro" },
        };
      }
      path = `${crypto.randomUUID()}.${data.file.contentType === PDF_TYPE ? "pdf" : data.file.contentType.split("/")[1]}`;
      const { error: upError } = await supabase.storage.from("invoices").upload(path, bytes, {
        contentType: data.file.contentType,
        upsert: false,
      });
      if (upError) throw new Error(`Não foi possível guardar o ficheiro: ${upError.message}`);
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
      existing: r.duplicate
        ? { status: r.duplicate.status, fileName: r.duplicate.fileName, reason: "qr" }
        : null,
    };
  });

const extractionSchema = z.object({
  invoiceId: z.string().uuid(),
});

export type ExtractInvoiceResult = {
  ok: true;
  invoiceId: string;
  itemCount: number;
  supplierMatched: boolean;
  duplicateOf: {
    id: string;
    status: string;
    invoiceNumber: string | null;
    fileName: string;
  } | null;
};

/**
 * Lê a fatura (PDF ou fotografia) com o Claude e grava as linhas numa só transação.
 * Se a fatura tiver QR da AT, o cabeçalho oficial (NIF, n.º, data, total) vem do QR.
 */
export const extractInvoice = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { invoiceId: string }) => extractionSchema.parse(input))
  .handler(async ({ data, context }): Promise<ExtractInvoiceResult> => {
    const { supabase } = context;
    // Só responsáveis: cada leitura é uma chamada paga à API da Anthropic.
    await assertResponsavel(context);

    const { data: invoice, error } = await supabase
      .from("invoices")
      .select("id, file_path, file_name, status")
      .eq("id", data.invoiceId)
      .single();
    if (error || !invoice) throw new Error("Fatura não encontrada");
    if (invoice.status !== "rascunho")
      throw new Error("Só é possível extrair dados de faturas em rascunho");
    if (!invoice.file_path) throw new Error("Fatura sem ficheiro");

    const { data: fileData, error: dlError } = await supabase.storage
      .from("invoices")
      .download(invoice.file_path);
    if (dlError || !fileData) throw new Error("Não foi possível ler o ficheiro da fatura");
    const base64 = Buffer.from(new Uint8Array(await fileData.arrayBuffer())).toString("base64");
    const ext = invoice.file_path.split(".").pop()?.toLowerCase() ?? "";
    const mimeType = EXT_MIME[ext] ?? (fileData.type || "image/jpeg");

    // Limites contados antes da chamada (a chamada custa mesmo que falhe).
    const { takeRateLimit, HOUR, DAY } = await import("@/lib/server/rate-limit");
    if (
      !(await takeRateLimit(`claude:invoice:${invoice.id}`, CLAUDE_READS_PER_INVOICE, 30 * DAY))
    ) {
      throw new Error(
        `Esta fatura já foi lida ${CLAUDE_READS_PER_INVOICE} vezes pelo Claude. Corrija ou acrescente as linhas à mão.`,
      );
    }
    if (!(await takeRateLimit("claude:all", CLAUDE_READS_PER_HOUR, HOUR))) {
      throw new Error(
        `Atingido o limite de ${CLAUDE_READS_PER_HOUR} leituras de faturas por hora. Tente mais tarde.`,
      );
    }

    // Erros de leitura chegam já com uma mensagem clara (InvoiceAiError).
    const parsed = await readInvoiceWithClaude({ mimeType, base64 });

    const { data: res, error: rpcError } = await supabase.rpc("apply_invoice_extraction", {
      _invoice_id: invoice.id,
      _data: JSON.parse(JSON.stringify(parsed)),
    });
    if (rpcError) throw new Error(rpcError.message);
    const r = res as unknown as {
      itemCount: number;
      supplierId: string | null;
      duplicateOf: {
        id: string;
        status: string;
        invoiceNumber: string | null;
        fileName: string;
      } | null;
    };
    return {
      ok: true,
      invoiceId: invoice.id,
      itemCount: r.itemCount,
      supplierMatched: !!r.supplierId,
      duplicateOf: r.duplicateOf,
    };
  });

const confirmSchema = z.object({
  invoiceId: z.string().uuid(),
  supplierId: z.string().uuid().nullable().optional(),
  /** Fornecedor novo (criado na confirmação, ou reutilizado se já existir com o mesmo NIF). */
  newSupplier: z
    .object({
      name: z.string().trim().min(1).max(200),
      nif: z.string().trim().max(20).nullable().optional(),
    })
    .nullable()
    .optional(),
  invoiceNumber: z.string().trim().max(100).nullable().optional(),
  invoiceDate: isoDateSchema.nullable().optional(),
  totalAmount: z.number().nonnegative().nullable().optional(),
  items: z.array(
    z.object({
      itemId: z.string().uuid(),
      productId: z.string().uuid().nullable().optional(),
      description: z.string().min(1).max(255),
      quantity: z.number().positive().max(100000),
      unit: z.string().min(1).max(40),
      /** Unidade escolhida no ecrã: de compra (multiplica pelo fator) ou de stock. */
      unitKind: z.enum(["purchase", "stock"]).optional(),
      unitPrice: z.number().nonnegative().max(1000000).nullable().optional(),
      totalPrice: z.number().nonnegative().max(1000000).nullable().optional(),
      lot: z.string().trim().max(60).nullable().optional(),
      expiryDate: isoDateSchema.nullable().optional(),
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
        newSupplier:
          data.supplierId || !data.newSupplier
            ? null
            : { name: data.newSupplier.name, nif: data.newSupplier.nif ?? null },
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
        ...(it.unitKind ? { unitKind: it.unitKind } : {}),
        unitPrice: it.unitPrice ?? null,
        totalPrice: it.totalPrice ?? null,
        lot: it.lot ?? null,
        expiryDate: it.expiryDate ?? null,
        status: it.status,
      })),
      ...(haccp ? { _haccp: haccp } : {}),
    });
    if (error) throw new Error(error.message);
    const r = res as unknown as {
      movementCount: number;
      findings: Finding[];
      supplierCreated: boolean;
    };
    return {
      ok: true as const,
      movementCount: r.movementCount,
      findings: r.findings,
      supplierCreated: r.supplierCreated,
    };
  });

const cancelSchema = z.object({
  invoiceId: z.string().uuid(),
  reason: z.string().trim().max(300).nullable().optional(),
  /** Confirmação com o código da app autenticadora — obrigatória para faturas confirmadas. */
  stepUpId: z.string().uuid().nullable().optional(),
  /** O responsável viu o aviso e aceita que o stock fique negativo. */
  acceptNegative: z.boolean().optional(),
});

export type NegativeStock = { product: string; unit: string; stock: number; after: number };

/**
 * Anula uma fatura. Não apaga nada: cria movimentos de estorno das entradas
 * (função `cancel_invoice`, transacional, só para responsáveis) e mantém os
 * registos HACCP.
 */
export const cancelInvoice = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: z.input<typeof cancelSchema>) => cancelSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { data: reversed, error } = await context.supabase.rpc("cancel_invoice", {
      _invoice_id: data.invoiceId,
      _reason: data.reason ?? "",
      // Sem código ao descartar um rascunho: a função SQL aceita NULL (os tipos gerados não o indicam).
      _step_up: (data.stepUpId ?? null) as string,
      ...(data.acceptNegative ? { _accept_negative: true } : {}),
    });
    if (error) {
      // Anulação que deixaria stock negativo: devolve a lista para o ecrã pedir confirmação
      // (o código de confirmação ainda não foi gasto e pode ser reutilizado).
      if (error.hint === "stock_negativo") {
        let negative: NegativeStock[] = [];
        try {
          negative = (JSON.parse(error.details ?? "[]") as NegativeStock[]).map((n) => ({
            ...n,
            stock: Number(n.stock),
            after: Number(n.after),
          }));
        } catch {
          /* mensagem sem detalhe */
        }
        return {
          ok: false as const,
          reason: "stock_negativo" as const,
          message: error.message,
          negative,
        };
      }
      throw new Error(error.message);
    }
    return { ok: true as const, reversed: reversed ?? 0 };
  });
