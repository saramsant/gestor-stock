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
    const { data: staff } = await supabase.from("staff").select("id").eq("auth_user_id", context.userId).maybeSingle();
    if (!staff) throw new Error("Funcionário não encontrado");

    const { error } = await supabase
      .from("haccp_non_conformities")
      .update({ resolved_at: new Date().toISOString(), resolved_by_staff_id: staff.id, corrective_action: data.correctiveAction })
      .eq("id", data.id);
    if (error) throw error;
    return { ok: true as const };
  });

const tempSchema = z.object({
  equipmentId: z.string().uuid(),
  temperature: z.number().min(-60).max(150),
  note: z.string().trim().max(300).nullable().optional(),
});

/** Regista uma leitura de temperatura; se estiver fora dos limites cria automaticamente uma não conformidade. */
export const recordTemperature = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: z.input<typeof tempSchema>) => tempSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { supabase } = context;
    const { data: staff } = await supabase.from("staff").select("id").eq("auth_user_id", context.userId).maybeSingle();
    if (!staff) throw new Error("Funcionário não encontrado");

    const { data: eq, error: eqErr } = await supabase.from("equipment").select("id, name, min_temp, max_temp, active").eq("id", data.equipmentId).single();
    if (eqErr || !eq || !eq.active) throw new Error("Equipamento não encontrado");

    const inRange = data.temperature >= Number(eq.min_temp) && data.temperature <= Number(eq.max_temp);
    const { error } = await supabase.from("equipment_temperatures").insert({
      equipment_id: eq.id,
      staff_id: staff.id,
      temperature: data.temperature,
      in_range: inRange,
      note: data.note?.trim() || null,
    });
    if (error) throw error;

    if (!inRange) {
      const { error: ncErr } = await supabase.from("haccp_non_conformities").insert({
        source: "temperatura",
        type: "temperatura",
        description: `${eq.name}: ${data.temperature}°C fora dos limites (${Number(eq.min_temp)}°C a ${Number(eq.max_temp)}°C)`,
        equipment_id: eq.id,
        staff_id: staff.id,
        corrective_action: data.note?.trim() || null,
      });
      if (ncErr) throw ncErr;
    }
    return { ok: true as const, inRange, min: Number(eq.min_temp), max: Number(eq.max_temp) };
  });

const cleaningSchema = z.object({
  taskIds: z.array(z.string().uuid()).min(1).max(50),
  zoneId: z.string().uuid().nullable().optional(),
  note: z.string().trim().max(300).nullable().optional(),
});

/** Regista uma ou mais tarefas de limpeza como feitas pelo funcionário atual. */
export const recordCleaning = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: z.input<typeof cleaningSchema>) => cleaningSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { supabase } = context;
    const { data: staff } = await supabase.from("staff").select("id").eq("auth_user_id", context.userId).maybeSingle();
    if (!staff) throw new Error("Funcionário não encontrado");
    const { error } = await supabase.from("cleaning_logs").insert(
      data.taskIds.map((taskId) => ({ task_id: taskId, zone_id: data.zoneId ?? null, staff_id: staff.id, note: data.note?.trim() || null })),
    );
    if (error) throw error;
    return { ok: true as const, count: data.taskIds.length };
  });
