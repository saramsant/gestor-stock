import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { Database } from "@/integrations/supabase/types";
import { maskPhone, normalizePhone } from "@/lib/phone";

/** Ações que exigem confirmação por código (iguais às da base de dados). */
export const STEP_UP_ACTIONS = ["cancel_invoice", "close_inventory", "staff_admin", "haccp_settings"] as const;
export type StepUpAction = (typeof STEP_UP_ACTIONS)[number];

export const STEP_UP_TTL_SECONDS = 180;

async function sessionResponsavel(context: { supabase: SupabaseClient<Database>; userId: string }) {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data: staff } = await supabaseAdmin
    .from("staff")
    .select("id, name, phone, active, must_change_pin")
    .eq("auth_user_id", context.userId)
    .maybeSingle();
  if (!staff || !staff.active || staff.must_change_pin) throw new Error("Sessão inválida");
  const { data: isAdmin } = await context.supabase.rpc("has_role", { _user_id: context.userId, _role: "responsavel" });
  if (!isAdmin) throw new Error("Sem permissão");
  return { staff, supabaseAdmin };
}

/** Gera um código e envia-o por WhatsApp para o telemóvel do responsável com a sessão aberta. */
export const requestStepUp = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { action: StepUpAction }) => z.object({ action: z.enum(STEP_UP_ACTIONS) }).parse(input))
  .handler(async ({ data, context }) => {
    const { staff, supabaseAdmin } = await sessionResponsavel(context);
    if (!staff.phone) {
      throw new Error("Não tem telemóvel registado. Registe-o aqui com o seu PIN, ou peça a outro responsável para o acrescentar na sua ficha (Funcionários).");
    }
    const { data: rows, error } = await supabaseAdmin.rpc("step_up_create", {
      _staff_id: staff.id,
      _action: data.action,
      _ttl_seconds: STEP_UP_TTL_SECONDS,
    });
    if (error) throw new Error(error.message);
    const row = (rows as unknown as Array<{ id: string; code: string }>)[0];
    if (!row) throw new Error("Não foi possível gerar o código");

    const { deliverOtp } = await import("@/lib/server/otp-delivery");
    const { channel } = await deliverOtp(staff.phone, row.code);
    return { challengeId: row.id, sentTo: maskPhone(staff.phone), channel, expiresInSeconds: STEP_UP_TTL_SECONDS };
  });

const MESSAGES: Record<string, string> = {
  invalid: "Código incorreto.",
  expired: "O código expirou. Peça um novo.",
  blocked: "Demasiadas tentativas erradas. Peça um código novo.",
  used: "Este código já foi usado. Peça um novo.",
};

/** Confirma o código recebido. Depois disso a ação pode ser feita uma vez (nos 5 minutos seguintes). */
export const verifyStepUp = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { challengeId: string; code: string }) =>
    z.object({ challengeId: z.string().uuid(), code: z.string().trim().regex(/^\d{6}$/, "O código tem 6 dígitos") }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const { staff, supabaseAdmin } = await sessionResponsavel(context);
    const { data: result, error } = await supabaseAdmin.rpc("step_up_verify", {
      _id: data.challengeId,
      _staff_id: staff.id,
      _code: data.code,
    });
    if (error) throw new Error(error.message);
    if (result !== "ok") return { ok: false as const, error: MESSAGES[String(result)] ?? "Código inválido." };
    return { ok: true as const };
  });

/* ------------------------------------------------------------------ *
 * Telemóvel do próprio responsável (M15): quem ainda não tem telemóvel
 * regista-o confirmando com o seu PIN e um código enviado para esse número.
 * ------------------------------------------------------------------ */

const OWN_PHONE_PIN_TRIES = 5;

/** Passo 1: confirma o PIN e envia um código para o número novo. */
export const startOwnPhone = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { phone: string; pin: string }) =>
    z
      .object({
        phone: z
          .string()
          .trim()
          .max(25)
          .transform((v, ctx) => {
            const p = normalizePhone(v);
            if (!p) ctx.addIssue({ code: "custom", message: "Telemóvel inválido (ex.: 912 345 678 ou +351 912 345 678)" });
            return p ?? "";
          }),
        pin: z.string().trim().regex(/^\d{6}$/, "O PIN tem 6 dígitos"),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const { staff, supabaseAdmin } = await sessionResponsavel(context);
    if (staff.phone) throw new Error("Já tem telemóvel registado. Para o mudar, use Funcionários (com o código enviado para o número atual).");
    const { takeRateLimit } = await import("@/lib/server/rate-limit");
    if (!(await takeRateLimit(`phone:pin:${staff.id}`, OWN_PHONE_PIN_TRIES, 15 * 60))) {
      throw new Error("Demasiadas tentativas. Aguarde 15 minutos.");
    }
    const { data: ok, error: pinError } = await supabaseAdmin.rpc("verify_pin", { _pin: data.pin });
    if (pinError) throw new Error(pinError.message);
    if (ok !== staff.id) throw new Error("PIN incorreto.");

    const { data: rows, error } = await supabaseAdmin.rpc("step_up_create_phone", {
      _staff_id: staff.id,
      _phone: data.phone,
      _ttl_seconds: STEP_UP_TTL_SECONDS,
    });
    if (error) throw new Error(error.message);
    const row = (rows as unknown as Array<{ id: string; code: string }>)[0];
    if (!row) throw new Error("Não foi possível gerar o código");
    const { deliverOtp } = await import("@/lib/server/otp-delivery");
    await deliverOtp(data.phone, row.code);
    return { challengeId: row.id, sentTo: maskPhone(data.phone), expiresInSeconds: STEP_UP_TTL_SECONDS };
  });

/** Passo 2: confirma o código recebido no número novo e grava-o na ficha. */
export const confirmOwnPhone = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { challengeId: string; code: string }) =>
    z.object({ challengeId: z.string().uuid(), code: z.string().trim().regex(/^\d{6}$/, "O código tem 6 dígitos") }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const { staff, supabaseAdmin } = await sessionResponsavel(context);
    const { data: result, error } = await supabaseAdmin.rpc("step_up_verify", {
      _id: data.challengeId,
      _staff_id: staff.id,
      _code: data.code,
    });
    if (error) throw new Error(error.message);
    if (result !== "ok") return { ok: false as const, error: MESSAGES[String(result)] ?? "Código inválido." };
    const { data: phone, error: setError } = await supabaseAdmin.rpc("set_own_phone", {
      _staff_id: staff.id,
      _challenge_id: data.challengeId,
    });
    if (setError) throw new Error(setError.message);
    const { audit } = await import("@/lib/server/audit");
    await audit(staff.id, "own_phone_set", { phone: maskPhone(String(phone)) });
    return { ok: true as const, sentTo: maskPhone(String(phone)) };
  });
