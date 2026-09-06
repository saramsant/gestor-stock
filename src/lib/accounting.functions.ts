import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

export type AccountingLine = {
  date: string;
  documentType: "Fatura" | "Entrada direta";
  documentNumber: string;
  supplier: string;
  nif: string;
  product: string;
  warehouse: string;
  quantity: number;
  unit: string;
  unitPrice: number | null;
  net: number;
  vatRate: number;
  vat: number;
  gross: number;
  invoiceId: string | null;
  movementId: string | null;
};

const round2 = (n: number) => Math.round(n * 100) / 100;

async function requireResponsavel(context: { supabase: any; userId: string }) {
  const { data: isAdmin } = await context.supabase.rpc("has_role", { _user_id: context.userId, _role: "responsavel" });
  if (!isAdmin) throw new Error("Sem permissão");
  const { data: staff } = await context.supabase.from("staff").select("id").eq("auth_user_id", context.userId).maybeSingle();
  if (!staff) throw new Error("Funcionário não encontrado");
  return staff.id as string;
}

/**
 * Constrói as linhas contabilísticas: movimentos de entrada com preço, ligados ou não a fatura.
 * mode "pending" → ainda não enviados no período; mode "export" → os de um envio específico.
 */
async function buildLines(
  supabase: any,
  opts: { from?: string | undefined; to?: string | undefined; exportId?: string | undefined },
): Promise<AccountingLine[]> {
  let q = supabase
    .from("stock_movements")
    .select(
      "id, created_at, quantity, input_quantity, input_unit, unit_price, invoice_id, product:products(name, vat_rate, stock_unit), warehouse:warehouses(name), supplier:suppliers(name, nif), invoice:invoices(id, invoice_number, invoice_date, status, supplier:suppliers(name, nif))",
    )
    .eq("type", "entrada")
    .order("created_at", { ascending: true })
    .limit(5000);
  if (opts.exportId) q = q.eq("accounting_export_id", opts.exportId);
  else {
    q = q.is("accounting_export_id", null);
    if (opts.from) q = q.gte("created_at", new Date(opts.from).toISOString());
    if (opts.to) q = q.lte("created_at", new Date(opts.to + "T23:59:59").toISOString());
  }
  const { data, error } = await q;
  if (error) throw error;

  return (data ?? [])
    .filter((m: any) => !m.invoice || m.invoice.status === "confirmada")
    .map((m: any) => {
      const price = m.unit_price == null ? null : Number(m.unit_price);
      const net = price == null ? 0 : round2(price * Number(m.quantity));
      const vatRate = Number(m.product?.vat_rate ?? 23);
      const vat = round2(net * (vatRate / 100));
      const sup = m.invoice?.supplier ?? m.supplier;
      return {
        date: (m.invoice?.invoice_date as string | null) ?? (m.created_at as string).slice(0, 10),
        documentType: m.invoice ? "Fatura" : "Entrada direta",
        documentNumber: m.invoice?.invoice_number ?? "",
        supplier: sup?.name ?? "",
        nif: sup?.nif ?? "",
        product: m.product?.name ?? "",
        warehouse: m.warehouse?.name ?? "",
        quantity: Number(m.quantity),
        unit: m.product?.stock_unit ?? m.input_unit,
        unitPrice: price,
        net,
        vatRate,
        vat,
        gross: round2(net + vat),
        invoiceId: m.invoice_id ?? null,
        movementId: m.id,
      } satisfies AccountingLine;
    });
}

const periodSchema = z.object({ from: z.string().optional(), to: z.string().optional() });

/** Linhas por enviar (pré-visualização). */
export const getPendingAccounting = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { from?: string; to?: string }) => periodSchema.parse(input))
  .handler(async ({ data, context }) => {
    await requireResponsavel(context);
    return buildLines(context.supabase, data);
  });

/** Cria um envio: marca faturas e movimentos como enviados e devolve as linhas. */
export const createAccountingExport = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { from?: string; to?: string; note?: string }) =>
    periodSchema.extend({ note: z.string().max(300).optional() }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const { supabase } = context;
    const staffId = await requireResponsavel(context);
    const lines = await buildLines(supabase, data);
    if (lines.length === 0) throw new Error("Não há movimentos por enviar neste período");

    const total = round2(lines.reduce((s, l) => s + l.gross, 0));
    const { data: exp, error } = await supabase
      .from("accounting_exports")
      .insert({
        exported_by_staff_id: staffId,
        period_from: data.from || null,
        period_to: data.to || null,
        row_count: lines.length,
        total_amount: total,
        note: data.note?.trim() || null,
      })
      .select("id")
      .single();
    if (error) throw error;

    // Marcação (movimentos não permitem UPDATE por RLS → service role, após verificação de perfil acima)
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const movementIds = lines.map((l) => l.movementId).filter(Boolean) as string[];
    const invoiceIds = [...new Set(lines.map((l) => l.invoiceId).filter(Boolean))] as string[];
    const { error: mErr } = await supabaseAdmin.from("stock_movements").update({ accounting_export_id: exp.id }).in("id", movementIds);
    if (mErr) throw mErr;
    if (invoiceIds.length) {
      const { error: iErr } = await supabaseAdmin.from("invoices").update({ accounting_export_id: exp.id }).in("id", invoiceIds).is("accounting_export_id", null);
      if (iErr) throw iErr;
    }

    await supabase.from("access_logs").insert({ staff_id: staffId, action: "accounting_export", details: { exportId: exp.id, rows: lines.length, total } as never });

    return { exportId: exp.id as string, lines };
  });

/** Linhas de um envio já feito (para voltar a descarregar). */
export const getAccountingExportLines = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { exportId: string }) => z.object({ exportId: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    await requireResponsavel(context);
    return buildLines(context.supabase, { exportId: data.exportId });
  });
