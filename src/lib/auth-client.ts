import type { QueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import type { AppRole } from "./auth.functions";

export type Me = {
  staff: { id: string; name: string; mustChangePin: boolean };
  roles: AppRole[];
};

export const ROLE_LABELS: Record<AppRole, string> = {
  auxiliar: "Auxiliar",
  cozinha: "Cozinha",
  responsavel: "Responsável",
};

export function hasRole(me: Me | null | undefined, role: AppRole) {
  return !!me?.roles.includes(role);
}

/** Where to land after login, by role priority. */
export function homeFor(roles: AppRole[]): "/inicio" | "/saida" | "/cozinha" {
  if (roles.includes("responsavel")) return "/inicio";
  if (roles.length > 1) return "/inicio";
  if (roles.includes("cozinha")) return "/cozinha";
  return "/saida";
}

export async function signOutEverywhere(queryClient: QueryClient) {
  await queryClient.cancelQueries();
  queryClient.clear();
  clearActivity();
  await supabase.auth.signOut();
}

export const IDLE_TIMEOUT_MS = 5 * 60_000;

/*
 * Inatividade — a hora da última atividade fica no localStorage, para que:
 *  - fechar o browser e voltar mais tarde não reabra a sessão de outra pessoa;
 *  - vários separadores contem como uma só atividade.
 */
const ACTIVITY_KEY = "stocks.lastActivity";
const DEVICE_KEY = "stocks.deviceId";

function safeGet(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeSet(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* armazenamento indisponível */
  }
}

export function markActivity(now = Date.now()) {
  safeSet(ACTIVITY_KEY, String(now));
}

export function lastActivity(): number | null {
  const v = Number(safeGet(ACTIVITY_KEY));
  return Number.isFinite(v) && v > 0 ? v : null;
}

function clearActivity() {
  try {
    window.localStorage.removeItem(ACTIVITY_KEY);
  } catch {
    /* ignorar */
  }
}

/** true se não houve atividade dentro do limite (ou se nunca foi registada). */
export function isSessionStale(now = Date.now()) {
  const last = lastActivity();
  return last == null || now - last > IDLE_TIMEOUT_MS;
}

/** Identificador estável deste aparelho, usado para limitar tentativas de PIN. */
export function getDeviceId(): string {
  let id = safeGet(DEVICE_KEY);
  if (!id) {
    id = crypto.randomUUID();
    safeSet(DEVICE_KEY, id);
  }
  return id;
}
