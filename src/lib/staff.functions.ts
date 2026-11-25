import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { Database } from "@/integrations/supabase/types";
import type { AppRole } from "./auth.functions";

const roleSchema = z.enum(["auxiliar", "cozinha", "responsavel"]);
const stepUpSchema = z.string().uuid();

async function assertResponsavel(context: { supabase: SupabaseClient<Database>; userId: string }) {
  const { data: isAdmin } = await context.supabase.rpc("has_role", {
    _user_id: context.userId,
    _role: "responsavel",
  });
  if (!isAdmin) throw new Error("Sem permissão");
}

/**
 * Gasta a confirmação por código (app autenticadora) — chamar depois das validações e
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

export type ProvisionalPin = {
  staffId: string;
  employeeNumber: number;
  name: string;
  code: string;
  expiresAt: string;
};

/** Número de funcionário de cada um (para entregar com o código). */
async function employeeNumbers(staffIds: string[]): Promise<Map<string, number>> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data, error } = await supabaseAdmin.from("staff").select("id, employee_number").in("id", staffIds);
  if (error) throw new Error(error.message);
  return new Map((data ?? []).map((r) => [r.id, r.employee_number]));
}

/**
 * Gera códigos provisórios (função SQL `issue_provisional_pins`, só com a chave de serviço):
 * 6 dígitos, únicos, válidos 72 h; o funcionário fica obrigado a definir o seu PIN.
 * Ficam também guardados cifrados, para o responsável os voltar a ver enquanto não forem usados.
 */
async function issueProvisional(staffIds: string[]): Promise<ProvisionalPin[]> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data, error } = await supabaseAdmin.rpc("issue_provisional_pins", {
    _staff_ids: staffIds,
    _hours: PROVISIONAL_PIN_HOURS,
  });
  if (error) throw new Error(error.message);
  const rows = data ?? [];
  const { storeProvisionalCodes } = await import("@/lib/server/provisional-codes");
  await storeProvisionalCodes(rows.map((r) => ({ staffId: r.staff_id, code: r.code })));
  const numbers = await employeeNumbers(rows.map((r) => r.staff_id));
  return rows
    .map((r) => ({
      staffId: r.staff_id,
      employeeNumber: numbers.get(r.staff_id) ?? 0,
      name: r.staff_name,
      code: r.code,
      expiresAt: r.expires_at,
    }))
    .sort((a, b) => a.employeeNumber - b.employeeNumber);
}

/** Cria um funcionário. O código de acesso é provisório e gerado pelo servidor (nunca escolhido). */
export const createStaff = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { name: string; roles: AppRole[]; stepUpId: string }) =>
    z
      .object({
        name: z.string().trim().min(2).max(80),
        roles: z.array(roleSchema).min(1),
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
      _hours: PROVISIONAL_PIN_HOURS,
    });
    if (error) throw new Error(error.message);
    const row = rows?.[0];
    if (!row) throw new Error("Erro ao criar funcionário");
    const { storeProvisionalCodes } = await import("@/lib/server/provisional-codes");
    await storeProvisionalCodes([{ staffId: row.staff_id, code: row.code }]);
    const numbers = await employeeNumbers([row.staff_id]);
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
        employeeNumber: numbers.get(row.staff_id) ?? 0,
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
      stepUpId: string;
    }) =>
      z
        .object({
          staffId: z.string().uuid(),
          name: z.string().trim().min(2).max(80).optional(),
          active: z.boolean().optional(),
          roles: z.array(roleSchema).min(1).optional(),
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

/** Quem já associou a app autenticadora (para a lista de Funcionários). */
export const listTotpStatus = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { data, error } = await context.supabase.rpc("staff_totp_status");
    if (error) throw new Error(error.message);
    return (data ?? []).filter((r) => r.enrolled).map((r) => r.staff_id);
  });

/**
 * Repor a app autenticadora de um funcionário (telemóvel perdido ou trocado):
 * na próxima confirmação, essa pessoa associa uma app nova com o seu PIN.
 */
export const resetStaffTotp = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { staffId: string; stepUpId: string }) =>
    z.object({ staffId: z.string().uuid(), stepUpId: stepUpSchema }).parse(input),
  )
  .handler(async ({ data, context }) => {
    await assertResponsavel(context);
    // Confirmação, reposição e registo de atividade numa só transação (função SQL `admin_reset_totp`).
    const { error } = await context.supabase.rpc("admin_reset_totp", {
      _staff_id: data.staffId,
      _step_up: data.stepUpId,
    });
    if (error) throw new Error(error.message);
    return { ok: true as const };
  });

const REVEAL_PIN_TRIES = 5;

/**
 * Mostra o código provisório ainda por usar de um funcionário, depois de o responsável
 * confirmar o seu próprio PIN. Os PINs pessoais nunca podem ser mostrados.
 */
export const revealProvisionalCode = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { staffId: string; pin: string }) =>
    z
      .object({ staffId: z.string().uuid(), pin: z.string().trim().regex(/^\d{6}$/, "O PIN tem 6 dígitos") })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    await assertResponsavel(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { staffIdOf, audit } = await import("@/lib/server/audit");
    const me = await staffIdOf(context.userId);
    if (!me) throw new Error("Sessão inválida");
    const { takeRateLimit } = await import("@/lib/server/rate-limit");
    if (!(await takeRateLimit(`reveal:pin:${me}`, REVEAL_PIN_TRIES, 15 * 60))) {
      return { ok: false as const, error: "Demasiadas tentativas. Aguarde 15 minutos." };
    }
    const { data: who, error: pinError } = await supabaseAdmin.rpc("verify_pin", { _pin: data.pin });
    if (pinError) throw new Error(pinError.message);
    if (who !== me) return { ok: false as const, error: "PIN incorreto." };

    const { data: target, error } = await supabaseAdmin
      .from("staff")
      .select("id, name, employee_number, must_change_pin, pin_provisional_expires_at, provisional_code_enc")
      .eq("id", data.staffId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!target) return { ok: false as const, error: "Funcionário não encontrado." };
    if (!target.must_change_pin) {
      return { ok: false as const, error: "Este funcionário já escolheu o seu PIN pessoal, que não pode ser mostrado." };
    }
    if (target.pin_provisional_expires_at && new Date(target.pin_provisional_expires_at) < new Date()) {
      return { ok: false as const, error: "O código provisório expirou. Gere um novo." };
    }
    const { decryptCode } = await import("@/lib/server/provisional-codes");
    const code = target.provisional_code_enc ? await decryptCode(target.id, target.provisional_code_enc) : null;
    if (!code) return { ok: false as const, error: "Este código não pode ser mostrado. Gere um novo." };
    await audit(me, "provisional_code_viewed", { staffId: target.id, name: target.name });
    return {
      ok: true as const,
      provisional: {
        staffId: target.id,
        employeeNumber: target.employee_number,
        name: target.name,
        code,
        expiresAt: target.pin_provisional_expires_at ?? "",
      } satisfies ProvisionalPin,
    };
  });
