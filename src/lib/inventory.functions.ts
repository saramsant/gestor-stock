import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

async function currentStaffId(context: { supabase: any; userId: string }) {
  const { data: staff } = await context.supabase.from("staff").select("id").eq("auth_user_id", context.userId).maybeSingle();
  if (!staff) throw new Error("Funcionário não encontrado");
  return staff.id as string;
}

/** Cria uma contagem de inventário para um armazém, com o stock teórico congelado no momento. */
export const startInventoryCount = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { warehouseId: string; note?: string }) =>
    z.object({ warehouseId: z.string().uuid(), note: z.string().trim().max(300).optional() }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const { supabase } = context;
    const staffId = await currentStaffId(context);

    const { data: open } = await supabase
      .from("inventory_counts")
      .select("id")
      .eq("warehouse_id", data.warehouseId)
      .is("closed_at", null)
      .maybeSingle();
    if (open) return { ok: true as const, countId: open.id as string, reused: true as const };

    const { data: products, error: pErr } = await supabase
      .from("products")
      .select("id")
      .eq("warehouse_id", data.warehouseId)
      .eq("active", true);
    if (pErr) throw pErr;
    if (!products || products.length === 0) throw new Error("Este armazém não tem produtos ativos");

    const { data: stocks, error: sErr } = await supabase.from("product_stock").select("product_id, stock");
    if (sErr) throw sErr;
    const stockMap = new Map((stocks ?? []).map((s: any) => [s.product_id as string, Number(s.stock)]));

    const { data: count, error } = await supabase
      .from("inventory_counts")
      .insert({ warehouse_id: data.warehouseId, staff_id: staffId, note: data.note?.trim() || null })
      .select("id")
      .single();
    if (error) throw error;

    const { error: lErr } = await supabase.from("inventory_count_lines").insert(
      products.map((p: any) => ({ count_id: count.id, product_id: p.id, theoretical: stockMap.get(p.id) ?? 0 })),
    );
    if (lErr) throw lErr;

    return { ok: true as const, countId: count.id as string, reused: false as const };
  });

/** Grava a quantidade contada de um produto (não altera stock; só ao fechar). */
export const saveCountLine = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { lineId: string; counted: number | null }) =>
    z.object({ lineId: z.string().uuid(), counted: z.number().min(0).max(1000000).nullable() }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const { supabase } = context;
    const { data: line, error: lErr } = await supabase
      .from("inventory_count_lines")
      .select("id, theoretical, count:inventory_counts(closed_at)")
      .eq("id", data.lineId)
      .single();
    if (lErr || !line) throw new Error("Linha não encontrada");
    if ((line as any).count?.closed_at) throw new Error("Este inventário já está fechado");

    const difference = data.counted == null ? null : data.counted - Number(line.theoretical);
    const { error } = await supabase
      .from("inventory_count_lines")
      .update({ counted: data.counted, difference })
      .eq("id", data.lineId);
    if (error) throw error;
    return { ok: true as const, difference };
  });

/**
 * Fecha o inventário. Para cada diferença cria um movimento de ajuste,
 * acertando o stock ao que foi realmente contado (função `close_inventory`,
 * numa só transação).
 */
export const closeInventoryCount = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { countId: string; stepUpId: string }) =>
    z.object({ countId: z.string().uuid(), stepUpId: z.string().uuid() }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const { data: res, error } = await context.supabase.rpc("close_inventory", { _count_id: data.countId, _step_up: data.stepUpId });
    if (error) throw new Error(error.message);
    const r = res as unknown as { counted: number; adjusted: number };
    return { ok: true as const, counted: r.counted, adjusted: r.adjusted };
  });
