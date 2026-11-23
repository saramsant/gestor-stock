/**
 * Registo de atividade (access_logs). Só corre no servidor, com a chave de serviço.
 * As anulações de faturas, fechos de inventário e limites HACCP são registados por
 * triggers na base de dados; aqui fica o que acontece no servidor (login, funcionários).
 */
export async function audit(
  staffId: string | null,
  action: string,
  details: Record<string, unknown> = {},
) {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { error } = await supabaseAdmin.rpc("audit", {
    _action: action,
    _details: JSON.parse(JSON.stringify(details)),
    ...(staffId ? { _staff_id: staffId } : {}),
  });
  // O registo não deve impedir a ação já feita; fica no log do servidor.
  if (error) console.error("audit falhou", action, error.message);
}

/** Id do funcionário da sessão (pelo utilizador Auth). */
export async function staffIdOf(userId: string): Promise<string | null> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data } = await supabaseAdmin
    .from("staff")
    .select("id")
    .eq("auth_user_id", userId)
    .maybeSingle();
  return data?.id ?? null;
}
