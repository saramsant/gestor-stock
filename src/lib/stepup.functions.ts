import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { Database } from "@/integrations/supabase/types";
import { base32Encode, hexToBytes, otpauthUri } from "@/lib/totp";

/** Ações que exigem confirmação por código (iguais às da base de dados). */
export const STEP_UP_ACTIONS = ["cancel_invoice", "close_inventory", "staff_admin", "haccp_settings"] as const;
export type StepUpAction = (typeof STEP_UP_ACTIONS)[number];

export const STEP_UP_TTL_SECONDS = 180;

const codeSchema = z.string().trim().regex(/^\d{6}$/, "O código tem 6 dígitos");

async function sessionResponsavel(context: { supabase: SupabaseClient<Database>; userId: string }) {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data: staff } = await supabaseAdmin
    .from("staff")
    .select("id, name, active, must_change_pin")
    .eq("auth_user_id", context.userId)
    .maybeSingle();
  if (!staff || !staff.active || staff.must_change_pin) throw new Error("Sessão inválida");
  const { data: isAdmin } = await context.supabase.rpc("has_role", { _user_id: context.userId, _role: "responsavel" });
  if (!isAdmin) throw new Error("Sem permissão");
  return { staff, supabaseAdmin };
}

/**
 * Abre um pedido de confirmação. O código vem da app autenticadora do responsável;
 * se ainda não tiver app associada, devolve `needsEnrollment` (o diálogo mostra a associação).
 */
export const requestStepUp = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { action: StepUpAction }) => z.object({ action: z.enum(STEP_UP_ACTIONS) }).parse(input))
  .handler(async ({ data, context }) => {
    const { staff, supabaseAdmin } = await sessionResponsavel(context);
    const { data: enrolled, error: enrolledError } = await supabaseAdmin.rpc("totp_enrolled", { _staff_id: staff.id });
    if (enrolledError) throw new Error(enrolledError.message);
    if (!enrolled) return { needsEnrollment: true as const };
    const { data: id, error } = await supabaseAdmin.rpc("step_up_start", {
      _staff_id: staff.id,
      _action: data.action,
      _ttl_seconds: STEP_UP_TTL_SECONDS,
    });
    if (error) throw new Error(error.message);
    return { needsEnrollment: false as const, challengeId: String(id), expiresInSeconds: STEP_UP_TTL_SECONDS };
  });

const MESSAGES: Record<string, string> = {
  invalid: "Código incorreto. Confirme que é o código de «Gestão de Stocks» na app e que a hora do telemóvel está certa.",
  expired: "O pedido expirou. Tente novamente.",
  blocked: "Demasiadas tentativas erradas. Feche e tente novamente.",
  used: "Este pedido já foi usado. Tente novamente.",
  not_enrolled: "Não tem app autenticadora associada.",
};

/** Confirma o código da app. Depois disso a ação pode ser feita uma vez (nos 5 minutos seguintes). */
export const verifyStepUp = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { challengeId: string; code: string }) =>
    z.object({ challengeId: z.string().uuid(), code: codeSchema }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const { staff, supabaseAdmin } = await sessionResponsavel(context);
    const { data: result, error } = await supabaseAdmin.rpc("step_up_verify_totp", {
      _id: data.challengeId,
      _staff_id: staff.id,
      _code: data.code,
    });
    if (error) throw new Error(error.message);
    if (result !== "ok") return { ok: false as const, error: MESSAGES[String(result)] ?? "Código inválido." };
    return { ok: true as const };
  });

/* ------------------------------------------------------------------ *
 * Associação da app autenticadora (Google Authenticator ou outra).
 * O próprio responsável associa-a, confirmando com o seu PIN; o segredo
 * só é mostrado nesse momento.
 * ------------------------------------------------------------------ */

const ENROLL_PIN_TRIES = 5;

/** Passo 1: confirma o PIN e devolve o QR (endereço otpauth) e o segredo para escrever à mão. */
export const beginTotpEnrollment = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { pin: string }) =>
    z.object({ pin: z.string().trim().regex(/^\d{6}$/, "O PIN tem 6 dígitos") }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const { staff, supabaseAdmin } = await sessionResponsavel(context);
    const { takeRateLimit } = await import("@/lib/server/rate-limit");
    if (!(await takeRateLimit(`totp:pin:${staff.id}`, ENROLL_PIN_TRIES, 15 * 60))) {
      throw new Error("Demasiadas tentativas. Aguarde 15 minutos.");
    }
    const { data: ok, error: pinError } = await supabaseAdmin.rpc("verify_pin", { _pin: data.pin });
    if (pinError) throw new Error(pinError.message);
    if (ok !== staff.id) throw new Error("PIN incorreto.");

    const { data: hex, error } = await supabaseAdmin.rpc("totp_enroll_begin", { _staff_id: staff.id });
    if (error) throw new Error(error.message);
    const secret = base32Encode(hexToBytes(String(hex)));
    return { secret, uri: otpauthUri(secret, staff.name) };
  });

const ENROLL_MESSAGES: Record<string, string> = {
  invalid: "Código incorreto. Confirme que digitou o código de «Gestão de Stocks» e que a hora do telemóvel está certa.",
  not_started: "Comece de novo a associação.",
  already: "A app autenticadora já está associada.",
  blocked: "Demasiadas tentativas erradas. Comece de novo a associação.",
};

/** Passo 2: o primeiro código certo da app confirma a associação. */
export const confirmTotpEnrollment = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { code: string }) => z.object({ code: codeSchema }).parse(input))
  .handler(async ({ data, context }) => {
    const { staff, supabaseAdmin } = await sessionResponsavel(context);
    const { data: result, error } = await supabaseAdmin.rpc("totp_enroll_confirm", {
      _staff_id: staff.id,
      _code: data.code,
    });
    if (error) throw new Error(error.message);
    if (result !== "ok") return { ok: false as const, error: ENROLL_MESSAGES[String(result)] ?? "Código inválido." };
    const { audit } = await import("@/lib/server/audit");
    await audit(staff.id, "totp_enrolled");
    return { ok: true as const };
  });
