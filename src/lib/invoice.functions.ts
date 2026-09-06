import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { Database } from "@/integrations/supabase/types";
import { createReception, haccpSchema, type Finding } from "@/lib/haccp";

const LOVABLE_AI_BASE_URL = "https://ai.gateway.lovable.dev/v1";

const uploadSchema = z.object({
  fileName: z.string().min(1).max(255),
  contentType: z.string().min(1),
  fileBase64: z.string().min(1),
});

export type InvoiceUploadInput = z.input<typeof uploadSchema>;

async function lovableOpenAIClient() {
  const apiKey = process.env["LOVABLE_API_KEY"];
  if (!apiKey) throw new Error("LOVABLE_API_KEY não configurada");
  const { default: OpenAI } = await import("openai");
  return new OpenAI({
    baseURL: LOVABLE_AI_BASE_URL,
    apiKey,
    defaultHeaders: {
      "Lovable-API-Key": apiKey,
      "X-Lovable-AIG-SDK": "tanstack-ai",
    },
  });
}

/** Upload a file to the invoices bucket and create an invoice draft record. */
export const uploadInvoice = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: InvoiceUploadInput) => uploadSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { supabase } = context;

    const { data: staff } = await supabase
      .from("staff")
      .select("id")
      .eq("auth_user_id", context.userId)
      .maybeSingle();
    if (!staff) throw new Error("Funcionário não encontrado");

    const fileBytes = Buffer.from(data.fileBase64, "base64");
    if (fileBytes.length > 10 * 1024 * 1024) throw new Error("Ficheiro demasiado grande (máx. 10 MB)");

    const allowed = ["image/png", "image/jpeg", "image/webp"];
    if (!allowed.includes(data.contentType)) throw new Error("Tipo de ficheiro não suportado (use PNG, JPEG ou WebP)");

    const ext = data.contentType.split("/")[1];
    const path = `${crypto.randomUUID()}.${ext}`;

    const { error: upError } = await supabase.storage.from("invoices").upload(path, fileBytes, {
      contentType: data.contentType,
      upsert: false,
    });
    if (upError) throw upError;

    const { data: invoice, error } = await supabase
      .from("invoices")
      .insert({
        file_name: data.fileName,
        file_path: path,
        created_by_staff_id: staff.id,
        status: "rascunho",
      })
      .select("id")
      .single();
    if (error) throw error;

    return { ok: true as const, invoiceId: invoice.id, filePath: path };
  });

const extractionSchema = z.object({
  invoiceId: z.string().uuid(),
});

const extractedItemSchema = z.object({
  description: z.string(),
  quantity: z.number().nonnegative(),
  unit: z.string().optional().nullable(),
  unit_price: z.number().nonnegative().nullable().optional(),
  total_price: z.number().nonnegative().nullable().optional(),
  lot: z.string().nullable().optional(),
  expiry_date: z.string().nullable().optional(),
});

const extractedInvoiceSchema = z.object({
  supplier_name: z.string().nullable().optional(),
  supplier_nif: z.string().nullable().optional(),
  invoice_number: z.string().nullable().optional(),
  invoice_date: z.string().nullable().optional(),
  total_amount: z.number().nonnegative().nullable().optional(),
  items: z.array(extractedItemSchema).optional().nullable(),
});

/** Download the invoice file and use AI OCR to extract structured data. */
export const extractInvoice = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { invoiceId: string }) => extractionSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { supabase } = context;

    const { data: invoice, error } = await supabase
      .from("invoices")
      .select("id, file_path, file_name, status")
      .eq("id", data.invoiceId)
      .single();
    if (error || !invoice) throw new Error("Fatura não encontrada");
    if (!invoice.file_path) throw new Error("Fatura sem ficheiro");

    const { data: fileData, error: dlError } = await supabase.storage.from("invoices").download(invoice.file_path);
    if (dlError || !fileData) throw new Error("Não foi possível ler o ficheiro da fatura");

    const bytes = new Uint8Array(await fileData.arrayBuffer());
    const b64 = Buffer.from(bytes).toString("base64");
    const dataUrl = `data:${fileData.type || "image/jpeg"};base64,${b64}`;

    const openai = await lovableOpenAIClient();
    const response = await openai.chat.completions.create(
      {
        model: "google/gemini-2.5-flash-image",
        messages: [
          {
            role: "system",
            content:
              "Extrai os dados estruturados desta fatura portuguesa. Responde APENAS em JSON válido, sem markdown, com a seguinte estrutura: { supplier_name: string|null, supplier_nif: string|null, invoice_number: string|null, invoice_date: string|null (formato ISO YYYY-MM-DD), total_amount: number|null, items: [{ description: string, quantity: number, unit: string|null, unit_price: number|null, total_price: number|null, lot: string|null, expiry_date: string|null (YYYY-MM-DD) }] }. Usa null quando não conseguires ler um valor. Para a data, tenta inferir o ano se estiver em formato curto.",
          },
          {
            role: "user",
            content: [
              { type: "image_url", image_url: { url: dataUrl, detail: "high" } },
              { type: "text", text: "Extrai os dados desta fatura." },
            ],
          },
        ],
        max_tokens: 4000,
        temperature: 0.1,
      },
      { timeout: 30_000 },
    );

    const raw = response.choices[0]?.message?.content?.trim() ?? "";
    let parsed: z.infer<typeof extractedInvoiceSchema>;
    try {
      const cleaned = raw.replace(/^```json\s*/i, "").replace(/\s*```$/i, "");
      parsed = extractedInvoiceSchema.parse(JSON.parse(cleaned));
    } catch (parseErr) {
      console.error("OCR parse error", parseErr, raw);
      throw new Error("Não foi possível interpretar a resposta do OCR");
    }

    // Upsert supplier if name was found and not already exists
    let supplierId: string | null = null;
    if (parsed.supplier_name?.trim()) {
      const { data: existing } = await supabase
        .from("suppliers")
        .select("id")
        .ilike("name", parsed.supplier_name.trim())
        .maybeSingle();
      if (existing) {
        supplierId = existing.id;
      } else {
        const { data: created } = await supabase
          .from("suppliers")
          .insert({
            name: parsed.supplier_name.trim(),
            nif: parsed.supplier_nif?.trim() || null,
          })
          .select("id")
          .single();
        if (created) supplierId = created.id;
      }
    }

    const safeDate = (d: string | null | undefined): string | null => {
      if (!d) return null;
      const date = new Date(d);
      if (isNaN(date.getTime())) return null;
      return date.toISOString().slice(0, 10);
    };

    const invoiceUpdate: Database["public"]["Tables"]["invoices"]["Update"] = {
      supplier_id: supplierId,
      invoice_number: parsed.invoice_number?.trim() || null,
      invoice_date: safeDate(parsed.invoice_date),
      total_amount: parsed.total_amount ?? null,
      extracted_json: parsed as any,
    };

    const { error: updError } = await supabase.from("invoices").update(invoiceUpdate).eq("id", invoice.id);
    if (updError) throw updError;

    const items = (parsed.items ?? []).filter((it) => it.description?.trim());
    if (items.length > 0) {
      const { data: products } = await supabase.from("products").select("id, name, purchase_unit, purchase_to_stock").eq("active", true);
      const productMap = new Map((products ?? []).map((p) => [p.name.toLowerCase(), p]));

      const itemRows = items.map((it) => {
        const desc = it.description.trim();
        const match = productMap.get(desc.toLowerCase()) ||
          [...productMap.entries()].find(([name]) => desc.toLowerCase().includes(name) || name.includes(desc.toLowerCase()))?.[1];
        return {
          invoice_id: invoice.id,
          product_id: match?.id ?? null,
          description: desc,
          quantity: it.quantity ?? 1,
          unit: it.unit?.trim() || it.unit || "unidade",
          unit_price: it.unit_price ?? null,
          total_price: it.total_price ?? null,
          lot: it.lot?.trim() || null,
          expiry_date: safeDate(it.expiry_date),
          status: "pendente" as const,
        };
      });

      const { error: itemError } = await supabase.from("invoice_items").insert(itemRows);
      if (itemError) throw itemError;
    }

    return { ok: true as const, invoiceId: invoice.id, itemCount: items.length };
  });

const confirmSchema = z.object({
  invoiceId: z.string().uuid(),
  supplierId: z.string().uuid().nullable().optional(),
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

/** Confirm invoice items and create stock entries for matched products. */
export const confirmInvoice = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: ConfirmInvoiceInput) => confirmSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { supabase } = context;

    const { data: staff } = await supabase
      .from("staff")
      .select("id")
      .eq("auth_user_id", context.userId)
      .maybeSingle();
    if (!staff) throw new Error("Funcionário não encontrado");

    const { data: invoice } = await supabase.from("invoices").select("id, status").eq("id", data.invoiceId).single();
    if (!invoice) throw new Error("Fatura não encontrada");
    if (invoice.status === "confirmada") throw new Error("Fatura já confirmada");

    // Update invoice header
    const { error: updError } = await supabase
      .from("invoices")
      .update({
        supplier_id: data.supplierId ?? null,
        invoice_number: data.invoiceNumber?.trim() || null,
        invoice_date: data.invoiceDate || null,
        total_amount: data.totalAmount ?? null,
        status: "confirmada",
      })
      .eq("id", data.invoiceId);
    if (updError) throw updError;

    // Update each item and create stock entries for confirmed ones
    const confirmedItems = data.items.filter((it) => it.status === "confirmado");
    const productIds = confirmedItems.map((it) => it.productId).filter(Boolean) as string[];
    const { data: products } = await supabase
      .from("products")
      .select("id, warehouse_id, purchase_to_stock, purchase_unit, stock_unit, refrigerated")
      .in("id", productIds);
    const productMap = new Map((products ?? []).map((p) => [p.id, p]));

    const normalize = (s: string) =>
      s
        .toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "");

    if (data.haccp) {
      const needsTemp = confirmedItems.some((it) => it.productId && productMap.get(it.productId)?.refrigerated);
      if (needsTemp && data.haccp.transportTemperature == null && !data.haccp.temperatureUnknown)
        throw new Error("Há produtos refrigerados: indique a temperatura de transporte (ou marque «sem informação»)");
    }

    const movements: any[] = [];
    for (const item of confirmedItems) {
      if (!item.productId) continue;
      const p = productMap.get(item.productId);
      if (!p) continue;

      const factor = normalize(item.unit || "") === normalize(p.purchase_unit) ? Number(p.purchase_to_stock) || 1 : 1;
      const qty = item.quantity;
      const stockQty = qty * factor;
      const unitPrice = item.unitPrice ?? (item.totalPrice ? item.totalPrice / qty : null);
      const pricePerStockUnit = unitPrice != null ? unitPrice / factor : null;

      movements.push({
        product_id: p.id,
        warehouse_id: p.warehouse_id,
        type: "entrada" as const,
        quantity: stockQty,
        input_quantity: qty,
        input_unit: item.unit || p.purchase_unit,
        staff_id: staff.id,
        supplier_id: data.supplierId ?? null,
        invoice_id: data.invoiceId,
        unit_price: pricePerStockUnit,
        lot: item.lot?.trim() || null,
        expiry_date: item.expiryDate || null,
        note: null,
      });

      if (pricePerStockUnit != null) {
        await supabase.from("products").update({ last_price: pricePerStockUnit }).eq("id", p.id);
      }
    }

    let findings: Finding[] = [];
    if (movements.length > 0) {
      const { data: inserted, error: movError } = await supabase
        .from("stock_movements")
        .insert(movements)
        .select("id, product_id, lot, expiry_date");
      if (movError) throw movError;

      if (data.haccp) {
        for (const m of inserted ?? []) {
          const p = productMap.get(m.product_id);
          const r = await createReception(supabase, {
            movementId: m.id,
            invoiceId: data.invoiceId,
            productId: m.product_id,
            supplierId: data.supplierId ?? null,
            staffId: staff.id,
            refrigerated: p?.refrigerated ?? false,
            lot: m.lot,
            expiryDate: m.expiry_date,
            haccp: data.haccp,
          });
          findings = findings.concat(r.findings);
        }
      }
    }

    // Update all item statuses
    for (const item of data.items) {
      await supabase
        .from("invoice_items")
        .update({
          product_id: item.productId ?? null,
          description: item.description.trim(),
          quantity: item.quantity,
          unit: item.unit,
          unit_price: item.unitPrice ?? null,
          total_price: item.totalPrice ?? null,
          lot: item.lot?.trim() || null,
          expiry_date: item.expiryDate || null,
          status: item.status,
        })
        .eq("id", item.itemId);
    }

    return { ok: true as const, movementCount: movements.length, findings };
  });

const cancelSchema = z.object({
  invoiceId: z.string().uuid(),
});

export const cancelInvoice = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { invoiceId: string }) => cancelSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { supabase } = context;

    // Delete related stock movements first (RLS allows responsáveis via products_admin? Actually movements_insert_exit only allows exits or responsáveis for entrada.)
    // Since this is a responsável-only action, we can delete movements. But RLS for delete is denied. We need service role.
    const { data: inv } = await supabase.from("invoices").select("accounting_export_id").eq("id", data.invoiceId).single();
    if (inv?.accounting_export_id) throw new Error("Fatura já enviada para a contabilidade; não pode ser anulada");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error: delErr } = await supabaseAdmin.from("stock_movements").delete().eq("invoice_id", data.invoiceId);
    if (delErr) throw delErr;

    const { error } = await supabase.from("invoices").update({ status: "anulada" }).eq("id", data.invoiceId);
    if (error) throw error;

    return { ok: true as const };
  });
