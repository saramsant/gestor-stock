import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { lisbonDayEndExclusiveIso, lisbonDayStartIso } from "@/lib/dates";
import { isoDateSchema } from "@/lib/validation";

export type PurchaseLine = {
  movementId: string;
  date: string;
  productId: string;
  product: string;
  warehouse: string;
  supplierId: string | null;
  supplier: string;
  quantity: number;
  unit: string;
  unitPrice: number | null;
  total: number | null;
  invoiceId: string | null;
  invoiceNumber: string | null;
};

async function requireResponsavel(context: { supabase: any; userId: string }) {
  const { data: isAdmin } = await context.supabase.rpc("has_role", {
    _user_id: context.userId,
    _role: "responsavel",
  });
  if (!isAdmin) throw new Error("Sem permissão");
}

/** Histórico de compras: movimentos de entrada, com filtros. */
export const getPurchaseHistory = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    (input: {
      productId?: string;
      supplierId?: string;
      warehouseId?: string;
      from?: string;
      to?: string;
    }) =>
      z
        .object({
          productId: z.string().uuid().optional(),
          supplierId: z.string().uuid().optional(),
          warehouseId: z.string().uuid().optional(),
          from: isoDateSchema.optional(),
          to: isoDateSchema.optional(),
        })
        .parse(input),
  )
  .handler(async ({ data, context }) => {
    await requireResponsavel(context);
    let q = context.supabase
      .from("stock_movements")
      .select(
        "id, created_at, quantity, input_quantity, input_unit, unit_price, product_id, supplier_id, invoice_id, product:products(name, stock_unit), warehouse:warehouses(name), supplier:suppliers(name), invoice:invoices(id, invoice_number, invoice_date, status, supplier_id, supplier:suppliers(name))",
      )
      .eq("type", "entrada")
      .order("created_at", { ascending: false })
      .limit(2000);
    if (data.productId) q = q.eq("product_id", data.productId);
    if (data.warehouseId) q = q.eq("warehouse_id", data.warehouseId);
    // Filtro no servidor, antes do limite de linhas (o movimento guarda o fornecedor da fatura).
    if (data.supplierId) q = q.eq("supplier_id", data.supplierId);
    // Dias inteiros no fuso de Lisboa (o servidor corre em UTC).
    if (data.from) q = q.gte("created_at", lisbonDayStartIso(data.from));
    if (data.to) q = q.lt("created_at", lisbonDayEndExclusiveIso(data.to));
    const { data: rows, error } = await q;
    if (error) throw error;

    const lines: PurchaseLine[] = (rows ?? [])
      .filter((m: any) => !m.invoice || m.invoice.status === "confirmada")
      .map((m: any) => {
        const supId = (m.invoice?.supplier_id as string | null) ?? m.supplier_id ?? null;
        const supName =
          (m.invoice?.supplier?.name as string | null) ?? (m.supplier?.name as string | null) ?? "";
        const price = m.unit_price == null ? null : Number(m.unit_price);
        return {
          movementId: m.id,
          date: (m.invoice?.invoice_date as string | null) ?? (m.created_at as string).slice(0, 10),
          productId: m.product_id,
          product: m.product?.name ?? "",
          warehouse: m.warehouse?.name ?? "",
          supplierId: supId,
          supplier: supName,
          quantity: Number(m.quantity),
          unit: m.product?.stock_unit ?? m.input_unit,
          unitPrice: price,
          total: price == null ? null : Math.round(price * Number(m.quantity) * 100) / 100,
          invoiceId: m.invoice?.id ?? null,
          invoiceNumber: m.invoice?.invoice_number ?? null,
        };
      });

    return lines;
  });

/** URL temporária para abrir/descarregar o ficheiro da fatura (bucket privado). */
export const getInvoiceDownloadUrl = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { invoiceId: string }) =>
    z.object({ invoiceId: z.string().uuid() }).parse(input),
  )
  .handler(async ({ data, context }) => {
    await requireResponsavel(context);
    const { data: inv, error } = await context.supabase
      .from("invoices")
      .select("file_path")
      .eq("id", data.invoiceId)
      .single();
    if (error || !inv) throw new Error("Fatura não encontrada");
    if (!inv.file_path)
      throw new Error("Esta fatura foi registada só pelo código QR, sem fotografia");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: signed, error: sErr } = await supabaseAdmin.storage
      .from("invoices")
      .createSignedUrl(inv.file_path, 300);
    if (sErr || !signed) throw new Error("Não foi possível abrir o ficheiro");
    return signed.signedUrl;
  });
