/**
 * Limites de utilização (rate limiting). Só corre no servidor.
 * Usa a função SQL `rate_limit_take` (chave de serviço): regista a utilização
 * e devolve false se o máximo na janela já foi atingido.
 */
export class RateLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RateLimitError";
  }
}

export async function takeRateLimit(
  key: string,
  max: number,
  windowSeconds: number,
): Promise<boolean> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data, error } = await supabaseAdmin.rpc("rate_limit_take", {
    _key: key,
    _max: max,
    _window_seconds: windowSeconds,
  });
  if (error) throw new Error(error.message);
  return data === true;
}

/** Lança RateLimitError com a mensagem indicada se o limite foi atingido. */
export async function enforceRateLimit(
  key: string,
  max: number,
  windowSeconds: number,
  message: string,
) {
  if (!(await takeRateLimit(key, max, windowSeconds))) throw new RateLimitError(message);
}

export const HOUR = 3600;
export const DAY = 86_400;
