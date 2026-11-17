import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { Database } from "@/integrations/supabase/types";
import { maskPhone } from "@/lib/phone";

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
      throw new Error("Não tem telemóvel registado. Peça a outro responsável para o acrescentar na sua ficha (Funcionários).");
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
