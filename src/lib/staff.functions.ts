import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { Database } from "@/integrations/supabase/types";
import { pinSchema, type AppRole } from "./auth.functions";
import { normalizePhone } from "./phone";

const roleSchema = z.enum(["auxiliar", "cozinha", "responsavel"]);
const stepUpSchema = z.string().uuid();
/** Telemóvel opcional; "" apaga. */
const phoneSchema = z
  .string()
  .trim()
  .max(25)
  .refine((v) => v === "" || normalizePhone(v) !== null, "Telemóvel inválido (ex.: 912 345 678 ou +351 912 345 678)")
  .transform((v) => (v === "" ? null : normalizePhone(v)));

async function assertResponsavel(context: { supabase: SupabaseClient<Database>; userId: string }) {
  const { data: isAdmin } = await context.supabase.rpc("has_role", {
    _user_id: context.userId,
    _role: "responsavel",
  });
  if (!isAdmin) throw new Error("Sem permissão");
}

/**
 * Gasta a confirmação por código (WhatsApp) — chamar depois das validações e
 * logo antes de gravar, para que um erro de validação não obrigue a pedir outro código.
 */
async function consumeStepUp(context: { supabase: SupabaseClient<Database> }, stepUpId: string) {
  const { error } = await context.supabase.rpc("step_up_consume", { _id: stepUpId, _action: "staff_admin" });
  if (error) throw new Error(error.message);
}

export const createStaff = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { name: string; pin: string; roles: AppRole[]; phone?: string; stepUpId: string }) =>
    z
      .object({
        name: z.string().trim().min(2).max(80),
        pin: pinSchema,
        roles: z.array(roleSchema).min(1),
        phone: phoneSchema.optional(),
        stepUpId: stepUpSchema,
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    await assertResponsavel(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { data: inUse } = await supabaseAdmin.rpc("pin_in_use", { _pin: data.pin });
    if (inUse) return { ok: false as const, error: "Esse PIN já está em uso. Escolha outro." };

    const { data: hash } = await supabaseAdmin.rpc("hash_pin", { _pin: data.pin });
    if (!hash) throw new Error("Erro ao encriptar PIN");

    await consumeStepUp(context, data.stepUpId);
    const { data: staff, error } = await supabaseAdmin
      .from("staff")
      .insert({ name: data.name, pin_hash: hash, must_change_pin: true, phone: data.phone ?? null })
      .select("id")
      .single();
    if (error || !staff) throw error ?? new Error("Erro ao criar funcionário");

    const { error: rolesError } = await supabaseAdmin
      .from("user_roles")
      .insert(data.roles.map((role) => ({ staff_id: staff.id, role })));
    if (rolesError) throw rolesError;

    return { ok: true as const, id: staff.id };
  });

export const updateStaff = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { staffId: string; name?: string; active?: boolean; roles?: AppRole[]; phone?: string; stepUpId: string }) =>
    z
      .object({
        staffId: z.string().uuid(),
        name: z.string().trim().min(2).max(80).optional(),
        active: z.boolean().optional(),
        roles: z.array(roleSchema).min(1).optional(),
        phone: phoneSchema.optional(),
        stepUpId: stepUpSchema,
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    await assertResponsavel(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    // Nunca deixar a instituição sem nenhum responsável ativo.
    const losesAdmin =
      data.active === false || (data.roles !== undefined && !data.roles.includes("responsavel"));
    if (losesAdmin) {
      const { data: admins, error: adminsError } = await supabaseAdmin
        .from("user_roles")
        .select("staff_id, staff!inner(active)")
        .eq("role", "responsavel")
        .eq("staff.active", true)
        .neq("staff_id", data.staffId);
      if (adminsError) throw adminsError;
      const { data: target } = await supabaseAdmin
        .from("user_roles")
        .select("id")
        .eq("staff_id", data.staffId)
        .eq("role", "responsavel")
        .maybeSingle();
      if (target && (admins ?? []).length === 0) {
        return { ok: false as const, error: "Tem de existir pelo menos um responsável ativo." };
      }
    }

    await consumeStepUp(context, data.stepUpId);
    const patch: { name?: string; active?: boolean; phone?: string | null } = {};
    if (data.name !== undefined) patch.name = data.name;
    if (data.active !== undefined) patch.active = data.active;
    if (data.phone !== undefined) patch.phone = data.phone;
    if (Object.keys(patch).length) {
      const { error } = await supabaseAdmin.from("staff").update(patch).eq("id", data.staffId);
      if (error) throw error;
    }

    if (data.roles) {
      // Acrescentar primeiro e só depois retirar: nunca fica sem perfis a meio.
      const { error: addError } = await supabaseAdmin
        .from("user_roles")
        .upsert(
          data.roles.map((role) => ({ staff_id: data.staffId, role })),
          { onConflict: "staff_id,role", ignoreDuplicates: true },
        );
      if (addError) throw addError;
      const { error: delError } = await supabaseAdmin
        .from("user_roles")
        .delete()
        .eq("staff_id", data.staffId)
        .not("role", "in", `(${data.roles.join(",")})`);
      if (delError) throw delError;
    }

    return { ok: true as const };
  });

export const resetStaffPin = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { staffId: string; pin: string; stepUpId: string }) =>
    z.object({ staffId: z.string().uuid(), pin: pinSchema, stepUpId: stepUpSchema }).parse(input),
  )
  .handler(async ({ data, context }) => {
    await assertResponsavel(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { data: inUse } = await supabaseAdmin.rpc("pin_in_use", {
      _pin: data.pin,
      _exclude_staff: data.staffId,
    });
    if (inUse) return { ok: false as const, error: "Esse PIN já está em uso. Escolha outro." };

    const { data: hash } = await supabaseAdmin.rpc("hash_pin", { _pin: data.pin });
    if (!hash) throw new Error("Erro ao encriptar PIN");

    await consumeStepUp(context, data.stepUpId);
    const { error } = await supabaseAdmin
      .from("staff")
      .update({ pin_hash: hash, must_change_pin: true })
      .eq("id", data.staffId);
    if (error) throw error;
    return { ok: true as const };
  });
