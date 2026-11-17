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

/** PIN no login: aceita ainda 4–5 dígitos para quem não mudou para o PIN de 6. */
export const loginPinSchema = z
  .string()
  .trim()
  .regex(/^\d{4,6}$/, "O PIN deve ter entre 4 e 6 dígitos");

const WINDOW_MINUTES = 15;
/** Falhas permitidas por aparelho (o requisito "8 tentativas"). */
const MAX_FAILED_PER_DEVICE = 8;
/** Falhas por IP: todos os aparelhos do lar partilham o mesmo IP público. */
const MAX_FAILED_PER_IP = 20;
/** Falhas no total, venham de onde vierem (contra ataques distribuídos). */
const MAX_FAILED_GLOBAL = 60;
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
  .inputValidator((input: { pin: string; deviceId?: string | null }) => ({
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
    const [byDevice, byIp, global] = await Promise.all([
      data.deviceId ? failures({ col: "device_id", value: data.deviceId }) : Promise.resolve(0),
      failures({ col: "ip", value: ip }),
      failures(),
    ]);
    if (byDevice >= MAX_FAILED_PER_DEVICE || byIp >= MAX_FAILED_PER_IP || global >= MAX_FAILED_GLOBAL) {
      return {
        ok: false as const,
        error: `Demasiadas tentativas. Aguarde ${WINDOW_MINUTES} minutos e tente de novo.`,
      };
    }

    const { data: staffId, error: verifyError } = await supabaseAdmin.rpc("verify_pin", {
      _pin: data.pin,
    });

    if (verifyError) {
      console.error("verify_pin failed", verifyError);
      return { ok: false as const, error: "Não foi possível validar o PIN. Tente novamente." };
    }

    if (!staffId) {
      await supabaseAdmin.from("login_attempts").insert({ ip, device_id: data.deviceId, success: false });
      return { ok: false as const, error: "PIN incorreto." };
    }

    const { data: staff, error: staffError } = await supabaseAdmin
      .from("staff")
      .select("id, name, auth_user_id, must_change_pin, active")
      .eq("id", staffId)
      .single();

    if (staffError || !staff || !staff.active) {
      return { ok: false as const, error: "Utilizador inativo." };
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

    await supabaseAdmin.from("login_attempts").insert({ ip, device_id: data.deviceId, success: true, staff_id: staff.id });
    // Limpeza: o histórico de tentativas só é preciso para as janelas de bloqueio.
    await supabaseAdmin
      .from("login_attempts")
      .delete()
      .lt("created_at", new Date(Date.now() - 7 * 86_400_000).toISOString());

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
  .inputValidator((input: { newPin: string }) => ({ newPin: pinSchema.parse(input.newPin) }))
  .handler(async ({ data, context }) => {
    const { data: staff } = await context.supabase
      .from("staff")
      .select("id")
      .eq("auth_user_id", context.userId)
      .maybeSingle();
    if (!staff) throw new Error("Funcionário não encontrado");

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    // Cada "PIN já em uso" revela o PIN de um colega: limitar estas respostas.
    const hourAgo = new Date(Date.now() - 60 * 60_000).toISOString();
    const { count: conflicts } = await supabaseAdmin
      .from("login_attempts")
      .select("id", { count: "exact", head: true })
      .eq("kind", "pin_conflict")
      .eq("staff_id", staff.id)
      .gte("created_at", hourAgo);
    if ((conflicts ?? 0) >= MAX_PIN_CONFLICTS_PER_HOUR) {
      return { ok: false as const, error: "Demasiadas tentativas. Peça ao responsável para redefinir o seu PIN." };
    }

    const { data: inUse } = await supabaseAdmin.rpc("pin_in_use", {
      _pin: data.newPin,
      _exclude_staff: staff.id,
    });
    if (inUse) {
      await supabaseAdmin
        .from("login_attempts")
        .insert({ ip: clientIp(), kind: "pin_conflict", staff_id: staff.id, success: false });
      return { ok: false as const, error: "Esse PIN não pode ser usado. Escolha outro." };
    }

    const { data: hash } = await supabaseAdmin.rpc("hash_pin", { _pin: data.newPin });
    if (!hash) throw new Error("Erro ao encriptar PIN");

    const { error } = await supabaseAdmin
      .from("staff")
      .update({ pin_hash: hash, must_change_pin: false })
      .eq("id", staff.id);
    if (error) throw error;
    return { ok: true as const };
  });
