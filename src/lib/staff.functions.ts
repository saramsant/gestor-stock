import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { Database } from "@/integrations/supabase/types";
import type { AppRole } from "./auth.functions";
import { normalizePhone } from "./phone";

const roleSchema = z.enum(["auxiliar", "cozinha", "responsavel"]);
const stepUpSchema = z.string().uuid();
/** Telemóvel opcional; "" apaga. */
const phoneSchema = z
  .string()
  .trim()
  .max(25)
  .refine(
    (v) => v === "" || normalizePhone(v) !== null,
    "Telemóvel inválido (ex.: 912 345 678 ou +351 912 345 678)",
  )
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
  const { error } = await context.supabase.rpc("step_up_consume", {
    _id: stepUpId,
    _action: "staff_admin",
  });
  if (error) throw new Error(error.message);
}

/** Validade dos códigos provisórios (horas) — decisão D2 do plano de correções. */
export const PROVISIONAL_PIN_HOURS = 72;

export type ProvisionalPin = { staffId: string; name: string; code: string; expiresAt: string };

/**
 * Gera códigos provisórios (função SQL `issue_provisional_pins`, só com a chave de serviço):
 * 6 dígitos, únicos, válidos 72 h; o funcionário fica obrigado a definir o seu PIN.
 */
async function issueProvisional(staffIds: string[]): Promise<ProvisionalPin[]> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data, error } = await supabaseAdmin.rpc("issue_provisional_pins", {
    _staff_ids: staffIds,
    _hours: PROVISIONAL_PIN_HOURS,
  });
  if (error) throw new Error(error.message);
  return (data ?? [])
    .map((r) => ({
      staffId: r.staff_id,
      name: r.staff_name,
      code: r.code,
      expiresAt: r.expires_at,
    }))
    .sort((a, b) => a.name.localeCompare(b.name, "pt"));
}

/** Cria um funcionário. O código de acesso é provisório e gerado pelo servidor (nunca escolhido). */
export const createStaff = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { name: string; roles: AppRole[]; phone?: string; stepUpId: string }) =>
    z
      .object({
        name: z.string().trim().min(2).max(80),
        roles: z.array(roleSchema).min(1),
        phone: phoneSchema.optional(),
        stepUpId: stepUpSchema,
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    await assertResponsavel(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    await consumeStepUp(context, data.stepUpId);
    // Funcionário, papéis e código provisório numa só transação (função SQL `admin_create_staff`).
    const { data: rows, error } = await supabaseAdmin.rpc("admin_create_staff", {
      _name: data.name,
      _roles: data.roles,
      ...(data.phone ? { _phone: data.phone } : {}),
      _hours: PROVISIONAL_PIN_HOURS,
    });
    if (error) throw new Error(error.message);
    const row = rows?.[0];
    if (!row) throw new Error("Erro ao criar funcionário");
    const { audit, staffIdOf } = await import("@/lib/server/audit");
    await audit(await staffIdOf(context.userId), "staff_created", {
      staffId: row.staff_id,
      name: row.staff_name,
      roles: data.roles,
      provisionalPin: true,
    });
    return {
      ok: true as const,
      id: row.staff_id,
      provisional: {
        staffId: row.staff_id,
        name: row.staff_name,
        code: row.code,
        expiresAt: row.expires_at,
      } satisfies ProvisionalPin,
    };
  });

export const updateStaff = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    (input: {
      staffId: string;
      name?: string;
      active?: boolean;
      roles?: AppRole[];
      phone?: string;
      stepUpId: string;
    }) =>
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
    // Tudo numa só transação (função SQL `admin_update_staff`, que volta a verificar o último responsável).
    const { error } = await supabaseAdmin.rpc("admin_update_staff", {
      _staff_id: data.staffId,
      ...(data.name !== undefined ? { _name: data.name } : {}),
      ...(data.active !== undefined ? { _active: data.active } : {}),
      ...(data.roles !== undefined ? { _roles: data.roles } : {}),
      ...(data.phone !== undefined ? { _phone: data.phone ?? "", _set_phone: true } : {}),
    });
    if (error) {
      if (/pelo menos um responsável ativo/.test(error.message))
        return { ok: false as const, error: error.message };
      throw new Error(error.message);
    }
    const { audit, staffIdOf } = await import("@/lib/server/audit");
    await audit(await staffIdOf(context.userId), "staff_updated", {
      staffId: data.staffId,
      ...(data.name !== undefined ? { name: data.name } : {}),
      ...(data.active !== undefined ? { active: data.active } : {}),
      ...(data.roles !== undefined ? { roles: data.roles } : {}),
      ...(data.phone !== undefined ? { phoneChanged: true } : {}),
    });
    return { ok: true as const };
  });

/** Novo código provisório para um funcionário (substitui o PIN atual; tem de o mudar no próximo acesso). */
export const issueProvisionalPin = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { staffId: string; stepUpId: string }) =>
    z.object({ staffId: z.string().uuid(), stepUpId: stepUpSchema }).parse(input),
  )
  .handler(async ({ data, context }) => {
    await assertResponsavel(context);
    await consumeStepUp(context, data.stepUpId);
    const [pin] = await issueProvisional([data.staffId]);
    if (!pin) throw new Error("Erro ao gerar o código provisório");
    const { audit, staffIdOf } = await import("@/lib/server/audit");
    await audit(await staffIdOf(context.userId), "provisional_pins_issued", { staff: [{ staffId: pin.staffId, name: pin.name }] });
    return { ok: true as const, provisional: pin };
  });

/**
 * Códigos provisórios para todos os funcionários ativos (incluindo quem os gera).
 * A lista só é mostrada uma vez: imprimir e entregar a cada pessoa.
 */
export const issueProvisionalPinsForAll = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { stepUpId: string }) =>
    z.object({ stepUpId: stepUpSchema }).parse(input),
  )
  .handler(async ({ data, context }) => {
    await assertResponsavel(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: active, error } = await supabaseAdmin
      .from("staff")
      .select("id")
      .eq("active", true);
    if (error) throw error;
    if (!active?.length) throw new Error("Não há funcionários ativos");
    await consumeStepUp(context, data.stepUpId);
    const provisional = await issueProvisional(active.map((s) => s.id));
    const { audit, staffIdOf } = await import("@/lib/server/audit");
    await audit(await staffIdOf(context.userId), "provisional_pins_issued", {
      all: true,
      staff: provisional.map((p) => ({ staffId: p.staffId, name: p.name })),
    });
    return { ok: true as const, provisional };
  });
