import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

/**
 * Inicia a contagem de um armazém (ou retoma a que está aberta), com o stock teórico
 * congelado — função SQL `start_inventory`, numa só transação.
 */
export const startInventoryCount = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { warehouseId: string; note?: string }) =>
    z
      .object({ warehouseId: z.string().uuid(), note: z.string().trim().max(300).optional() })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const { data: res, error } = await context.supabase.rpc("start_inventory", {
      _warehouse_id: data.warehouseId,
      ...(data.note ? { _note: data.note } : {}),
    });
    if (error) throw new Error(error.message);
    const r = res as unknown as { countId: string; reused: boolean };
    return { ok: true as const, countId: r.countId, reused: r.reused };
  });

/**
 * Grava a quantidade contada (não altera stock; só ao fechar). A diferença desconta
 * os movimentos feitos desde o início da contagem (função SQL `save_count_line`).
 */
export const saveCountLine = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { lineId: string; counted: number | null }) =>
    z
      .object({ lineId: z.string().uuid(), counted: z.number().min(0).max(1000000).nullable() })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const { data: res, error } = await context.supabase.rpc("save_count_line", {
      _line_id: data.lineId,
      // NULL limpa a contagem (a função SQL aceita-o; os tipos gerados não o indicam).
      _counted: data.counted as number,
    });
    if (error) throw new Error(error.message);
    const r = res as unknown as { difference: number | null; expected: number | null };
    return { ok: true as const, difference: r.difference == null ? null : Number(r.difference) };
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
    const { data: res, error } = await context.supabase.rpc("close_inventory", {
      _count_id: data.countId,
      _step_up: data.stepUpId,
    });
    if (error) throw new Error(error.message);
    const r = res as unknown as { counted: number; adjusted: number };
    return { ok: true as const, counted: r.counted, adjusted: r.adjusted };
  });
