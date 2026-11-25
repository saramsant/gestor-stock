import { createServerFn } from "@tanstack/react-start";
import { getRequestHeader, getRequestIP } from "@tanstack/react-start/server";
import { createClient } from "@supabase/supabase-js";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { Database } from "@/integrations/supabase/types";

export type AppRole = Database["public"]["Enums"]["app_role"];

/** PIN novo (criar, redefinir, alterar): exatamente 6 dígitos. */
export const pinSchema = z
  .string()
  .trim()
  .regex(/^\d{6}$/, "O PIN deve ter 6 dígitos");

/** PIN no login: 6 dígitos (desde a Fase R1 todos têm PIN ou código provisório de 6). */
export const loginPinSchema = pinSchema;

const WINDOW_MINUTES = 15;
/** Falhas permitidas por aparelho (o requisito "8 tentativas"). */
const MAX_FAILED_PER_DEVICE = 8;
/**
 * Falhas por IP numa janela de 15 min (todos os aparelhos do lar partilham o mesmo IP público).
 * A partir da 5.ª, cada tentativa espera mais (1 s, 2 s, 4 s… até 30 s); às 20 o IP fica bloqueado.
 * Não há bloqueio global (impediria a instituição inteira de entrar): falhas anormais
 * aparecem como aviso no Painel do responsável (login_failures_recent).
 */
const MAX_FAILED_PER_IP = 20;
const DELAY_AFTER_FAILURES = 5;
const MAX_DELAY_MS = 30_000;
/** Mudanças de PIN por funcionário e por hora. */
const MAX_PIN_CHANGES_PER_HOUR = 10;

/** Espera antes de verificar o PIN, conforme as falhas anteriores deste IP. */
export function loginDelayMs(previousFailures: number) {
  if (previousFailures < DELAY_AFTER_FAILURES) return 0;
  return Math.min(MAX_DELAY_MS, 1000 * 2 ** (previousFailures - DELAY_AFTER_FAILURES));
}
/** Tentativas de mudança de PIN que colidem com o PIN de outra pessoa, por hora. */
const MAX_PIN_CONFLICTS_PER_HOUR = 3;

/**
 * IP real do cliente. Não usamos o primeiro valor de X-Forwarded-For porque é
 * definido pelo próprio cliente; o proxy (Cloudflare) envia cf-connecting-ip.
 */
function clientIp() {
  return getRequestHeader("cf-connecting-ip")?.trim() || getRequestIP() || "unknown";
}

function staffEmail(staffId: string) {
  return `staff-${staffId}@stocks.internal`;
}

function createPublishableClient() {
  const url = process.env["SUPABASE_URL"]!;
  const key = process.env["SUPABASE_PUBLISHABLE_KEY"]!;
  return createClient<Database>(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, storage: undefined },
    global: {
      fetch: (input, init) => {
        const h = new Headers(init?.headers);
        if (key.startsWith("sb_") && h.get("Authorization") === `Bearer ${key}`) {
          h.delete("Authorization");
        }
        h.set("apikey", key);
        return fetch(input, { ...init, headers: h });
      },
    },
  });
}

export const loginWithPin = createServerFn({ method: "POST" })
  .inputValidator((input: { number: number; pin: string; deviceId?: string | null }) => ({
    number: z.coerce.number().int().min(1, "Número de funcionário inválido").max(99999).parse(input.number),
    pin: loginPinSchema.parse(input.pin),
    deviceId: z.string().trim().max(64).nullable().optional().parse(input.deviceId) || null,
  }))
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const ip = clientIp();
    const since = new Date(Date.now() - WINDOW_MINUTES * 60_000).toISOString();

    const failures = (filter?: { col: "ip" | "device_id"; value: string }) => {
      let q = supabaseAdmin
        .from("login_attempts")
        .select("id", { count: "exact", head: true })
        .eq("kind", "login")
        .eq("success", false)
        .gte("created_at", since);
      if (filter) q = q.eq(filter.col, filter.value);
      return q.then((r) => r.count ?? 0);
    };
    const counts = () =>
      Promise.all([
        data.deviceId ? failures({ col: "device_id", value: data.deviceId }) : Promise.resolve(0),
        failures({ col: "ip", value: ip }),
      ]);
    const blocked = (byDevice: number, byIp: number) =>
      byIp >= MAX_FAILED_PER_IP
        ? `Demasiadas tentativas a partir desta rede. Aguarde ${WINDOW_MINUTES} minutos e tente de novo.`
        : byDevice >= MAX_FAILED_PER_DEVICE
          ? `Demasiadas tentativas neste aparelho. Aguarde ${WINDOW_MINUTES} minutos e tente de novo.`
          : null;

    const [deviceBefore, ipBefore] = await counts();
    const stop = blocked(deviceBefore, ipBefore);
    if (stop) return { ok: false as const, error: stop };

    // A tentativa fica registada já (como falhada) e só passa a «sucesso» no fim:
    // pedidos em paralelo contam uns com os outros e não contornam o limite.
    const { data: attempt } = await supabaseAdmin
      .from("login_attempts")
      .insert({ ip, device_id: data.deviceId, success: false })
      .select("id")
      .single();
    const [deviceNow, ipNow] = await counts();
    const stopNow = blocked(deviceNow - 1, ipNow - 1);
    if (stopNow) return { ok: false as const, error: stopNow };

    const delay = loginDelayMs(ipNow - 1);
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));

    const { data: staffId, error: verifyError } = await supabaseAdmin.rpc("verify_login", {
      _number: data.number,
      _pin: data.pin,
    });

    if (verifyError) {
      console.error("verify_login failed", verifyError);
      return { ok: false as const, error: "Não foi possível validar o PIN. Tente novamente." };
    }

    if (!staffId) {
      return { ok: false as const, error: "Número de funcionário ou código incorreto." };
    }

    const { data: staff, error: staffError } = await supabaseAdmin
      .from("staff")
      .select("id, name, auth_user_id, must_change_pin, active, pin_provisional_expires_at")
      .eq("id", staffId)
      .single();

    if (staffError || !staff || !staff.active) {
      return { ok: false as const, error: "Utilizador inativo." };
    }

    // Código provisório (gerado pelo responsável) fora do prazo de 72 h.
    if (
      staff.must_change_pin &&
      staff.pin_provisional_expires_at &&
      new Date(staff.pin_provisional_expires_at) < new Date()
    ) {
      return {
        ok: false as const,
        error: "O seu código provisório expirou. Peça um código novo ao responsável.",
      };
    }

    let authUserId = staff.auth_user_id;
    const email = staffEmail(staff.id);

    if (!authUserId) {
      const { data: created, error: createError } = await supabaseAdmin.auth.admin.createUser({
        email,
        email_confirm: true,
        password: crypto.randomUUID() + crypto.randomUUID(),
        user_metadata: { staff_id: staff.id, name: staff.name },
      });
      if (createError || !created.user) {
        console.error("createUser failed", createError);
        return { ok: false as const, error: "Erro ao preparar a conta. Contacte o responsável." };
      }
      authUserId = created.user.id;
      await supabaseAdmin.from("staff").update({ auth_user_id: authUserId }).eq("id", staff.id);
    }

    const { data: link, error: linkError } = await supabaseAdmin.auth.admin.generateLink({
      type: "magiclink",
      email,
    });
    if (linkError || !link.properties?.hashed_token) {
      console.error("generateLink failed", linkError);
      return { ok: false as const, error: "Erro ao iniciar sessão. Tente novamente." };
    }

    const publicClient = createPublishableClient();
    const { data: verified, error: otpError } = await publicClient.auth.verifyOtp({
      token_hash: link.properties.hashed_token,
      type: "magiclink",
    });
    if (otpError || !verified.session) {
      console.error("verifyOtp failed", otpError);
      return { ok: false as const, error: "Erro ao iniciar sessão. Tente novamente." };
    }

    const { data: roleRows } = await supabaseAdmin
      .from("user_roles")
      .select("role")
      .eq("staff_id", staff.id);

    if (attempt) {
      await supabaseAdmin
        .from("login_attempts")
        .update({ success: true, staff_id: staff.id })
        .eq("id", attempt.id);
    } else {
      await supabaseAdmin
        .from("login_attempts")
        .insert({ ip, device_id: data.deviceId, success: true, staff_id: staff.id });
    }
    // (A limpeza das tentativas antigas é feita todos os dias por purge_technical_data.)
    const { audit } = await import("@/lib/server/audit");
    await audit(staff.id, "login", { ip, deviceId: data.deviceId, provisional: staff.must_change_pin });

    return {
      ok: true as const,
      session: {
        access_token: verified.session.access_token,
        refresh_token: verified.session.refresh_token,
      },
      staff: { id: staff.id, name: staff.name, mustChangePin: staff.must_change_pin },
      roles: (roleRows ?? []).map((r) => r.role as AppRole),
    };
  });

export const getMe = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { data: staff, error } = await context.supabase
      .from("staff")
      .select("id, name, must_change_pin, active")
      .eq("auth_user_id", context.userId)
      .maybeSingle();

    if (error || !staff) return null;

    const { data: roleRows } = await context.supabase
      .from("user_roles")
      .select("role")
      .eq("staff_id", staff.id);

    return {
      staff: { id: staff.id, name: staff.name, mustChangePin: staff.must_change_pin },
      roles: (roleRows ?? []).map((r) => r.role as AppRole),
    };
  });

export const changeMyPin = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { currentPin: string; newPin: string }) => ({
    currentPin: pinSchema.parse(input.currentPin),
    newPin: pinSchema.parse(input.newPin),
  }))
  .handler(async ({ data, context }) => {
    const { data: staff } = await context.supabase
      .from("staff")
      .select("id")
      .eq("auth_user_id", context.userId)
      .maybeSingle();
    if (!staff) throw new Error("Funcionário não encontrado");

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { takeRateLimit, HOUR } = await import("@/lib/server/rate-limit");
    if (!(await takeRateLimit(`pin:change:${staff.id}`, MAX_PIN_CHANGES_PER_HOUR, HOUR))) {
      return { ok: false as const, error: "Demasiadas tentativas de mudar o PIN na última hora. Tente mais tarde." };
    }

    // Cada "PIN já em uso" revela o PIN de um colega: limitar estas respostas.
    const hourAgo = new Date(Date.now() - 60 * 60_000).toISOString();
    const { count: conflicts } = await supabaseAdmin
      .from("login_attempts")
      .select("id", { count: "exact", head: true })
      .eq("kind", "pin_conflict")
      .eq("staff_id", staff.id)
      .gte("created_at", hourAgo);
    if ((conflicts ?? 0) >= MAX_PIN_CONFLICTS_PER_HOUR) {
      return { ok: false as const, error: "Demasiadas tentativas. Peça ao responsável um código provisório novo." };
    }

    // Confirma o PIN atual (ou código provisório), verifica repetidos e grava numa só transação
    // (função SQL `change_staff_pin`, com trinco).
    const { data: result, error } = await supabaseAdmin.rpc("change_staff_pin", {
      _staff_id: staff.id,
      _current: data.currentPin,
      _pin: data.newPin,
    });
    if (error) throw new Error(error.message);
    switch (result) {
      case "ok": {
        const { audit } = await import("@/lib/server/audit");
        await audit(staff.id, "pin_changed");
        return { ok: true as const };
      }
      case "wrong_current":
        return { ok: false as const, error: "O PIN atual (ou o código provisório) está errado.", field: "current" as const };
      case "expired":
        return { ok: false as const, error: "O seu código provisório expirou. Peça um código novo ao responsável." };
      case "same":
        return { ok: false as const, error: "O PIN novo tem de ser diferente do atual." };
      default:
        await supabaseAdmin.from("login_attempts").insert({ ip: clientIp(), kind: "pin_conflict", staff_id: staff.id, success: false });
        return { ok: false as const, error: "Esse PIN não pode ser usado. Escolha outro." };
    }
  });
