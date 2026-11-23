import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { isoDateSchema } from "@/lib/validation";
import type { ConsumptionRow, ExportData, ExportInvoice } from "@/lib/accounting";

const periodSchema = z.object({ from: isoDateSchema, to: isoDateSchema });

export type ExportPreview = {
  toExport: number;
  toExportTotal: number;
  alreadyExported: number;
  drafts: number;
  withoutTotal: number;
};

/** Quantas faturas do período seriam exportadas (função SQL `accounting_export_preview`). */
export const previewAccountingExport = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { from: string; to: string }) => periodSchema.parse(input))
  .handler(async ({ data, context }): Promise<ExportPreview> => {
    const { data: res, error } = await context.supabase.rpc("accounting_export_preview", {
      _from: data.from,
      _to: data.to,
    });
    if (error) throw new Error(error.message);
    const r = res as unknown as ExportPreview;
    return { ...r, toExportTotal: Number(r.toExportTotal) };
  });

/**
 * Cria a exportação: marca como enviadas as faturas confirmadas do período ainda não
 * exportadas (ficam bloqueadas) — função SQL `create_accounting_export`, numa só transação.
 */
export const createAccountingExport = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { from: string; to: string; note?: string }) =>
    periodSchema.extend({ note: z.string().trim().max(300).optional() }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const { data: id, error } = await context.supabase.rpc("create_accounting_export", {
      _from: data.from,
      _to: data.to,
      ...(data.note ? { _note: data.note } : {}),
    });
    if (error) throw new Error(error.message);
    return { ok: true as const, exportId: id as string };
  });

/** Dados de uma exportação (para gerar o ficheiro, agora ou mais tarde). */
export const getAccountingExport = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { exportId: string }) =>
    z.object({ exportId: z.string().uuid() }).parse(input),
  )
  .handler(async ({ data, context }): Promise<ExportData> => {
    const { supabase } = context;
    const { data: exp, error } = await supabase
      .from("accounting_exports")
      .select(
        "id, period_from, period_to, row_count, total_amount, note, created_at, staff:staff(name)",
      )
      .eq("id", data.exportId)
      .single();
    if (error || !exp) throw new Error("Exportação não encontrada");

    const { data: invoices, error: invError } = await supabase
      .from("invoices")
      .select(
        "id, invoice_number, invoice_date, created_at, atcud, document_type, total_amount, qr_data, supplier:suppliers(name, nif), items:invoice_items(description, quantity, unit, unit_price, total_price, status, product:products(name, vat_rate, warehouse:warehouses(name), category:categories(name)))",
      )
      .eq("accounting_export_id", data.exportId);
    if (invError) throw new Error(invError.message);

    const { data: consumption, error: cError } = await supabase.rpc("accounting_consumption", {
      _from: exp.period_from!,
      _to: exp.period_to!,
    });
    if (cError) throw new Error(cError.message);

    const staff = (exp as unknown as { staff: { name: string } | null }).staff;
    return {
      export: {
        id: exp.id,
        period_from: exp.period_from!,
        period_to: exp.period_to!,
        row_count: exp.row_count,
        total_amount: Number(exp.total_amount),
        note: exp.note,
        created_at: exp.created_at,
        exported_by: staff?.name ?? null,
      },
      invoices: (invoices ?? []).map((inv) => {
        const i = inv as unknown as Omit<ExportInvoice, "items"> & {
          items: (ExportInvoice["items"][number] & { status: string })[];
        };
        return { ...i, items: i.items.filter((it) => it.status === "confirmado") };
      }),
      consumption: (consumption ?? []) as unknown as ConsumptionRow[],
    };
  });
