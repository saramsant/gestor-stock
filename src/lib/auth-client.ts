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
  await supabase.auth.signOut();
}

export const IDLE_TIMEOUT_MS = 5 * 60_000;
