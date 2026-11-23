import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

const resolveSchema = z.object({
  id: z.string().uuid(),
  correctiveAction: z.string().trim().min(2).max(500),
});

/** Marca uma não conformidade como resolvida, registando a ação corretiva. */
export const resolveNonConformity = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: z.input<typeof resolveSchema>) => resolveSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { supabase } = context;
    const { data: staff } = await supabase
      .from("staff")
      .select("id")
      .eq("auth_user_id", context.userId)
      .maybeSingle();
    if (!staff) throw new Error("Funcionário não encontrado");

    const { data: updated, error } = await supabase
      .from("haccp_non_conformities")
      .update({
        resolved_at: new Date().toISOString(),
        resolved_by_staff_id: staff.id,
        corrective_action: data.correctiveAction,
      })
      .eq("id", data.id)
      .select("id");
    if (error) throw error;
    if (!updated?.length)
      throw new Error(
        "Não conformidade não encontrada, já resolvida ou sem permissão para a resolver",
      );
    return { ok: true as const };
  });

const tempSchema = z.object({
  equipmentId: z.string().uuid(),
  temperature: z.number().min(-60).max(150),
  note: z.string().trim().max(300).nullable().optional(),
  clientOpId: z.string().uuid().optional(),
});

/** Regista uma leitura de temperatura; se estiver fora dos limites cria automaticamente uma não conformidade. */
export const recordTemperature = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: z.input<typeof tempSchema>) => tempSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { data: res, error } = await context.supabase.rpc("record_temperature", {
      _equipment_id: data.equipmentId,
      _temperature: data.temperature,
      ...(data.note ? { _note: data.note } : {}),
      ...(data.clientOpId ? { _client_op_id: data.clientOpId } : {}),
    });
    if (error) throw new Error(error.message);
    const r = res as unknown as { inRange: boolean; min: number; max: number; duplicate: boolean };
    return {
      ok: true as const,
      inRange: r.inRange,
      min: Number(r.min),
      max: Number(r.max),
      duplicate: r.duplicate,
    };
  });

const cleaningSchema = z.object({
  taskIds: z.array(z.string().uuid()).min(1).max(50),
  zoneId: z.string().uuid().nullable().optional(),
  note: z.string().trim().max(300).nullable().optional(),
  clientOpId: z.string().uuid().optional(),
});

/** Regista uma ou mais tarefas de limpeza como feitas pelo funcionário atual. */
export const recordCleaning = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: z.input<typeof cleaningSchema>) => cleaningSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { data: res, error } = await context.supabase.rpc("record_cleaning", {
      _task_ids: data.taskIds,
      ...(data.zoneId ? { _zone_id: data.zoneId } : {}),
      ...(data.note ? { _note: data.note } : {}),
      ...(data.clientOpId ? { _client_op_id: data.clientOpId } : {}),
    });
    if (error) throw new Error(error.message);
    const r = res as unknown as { count: number; duplicate: boolean };
    return { ok: true as const, count: r.count, duplicate: r.duplicate };
  });
