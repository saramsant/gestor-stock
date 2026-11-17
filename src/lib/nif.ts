/** NIF sem espaços/pontos/traços e sem o prefixo «PT» (igual a `normalize_nif` na base de dados). */
export function normalizeNif(s: string | null | undefined): string {
  let v = (s ?? "").replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  if (/^PT\d{9}$/.test(v)) v = v.slice(2);
  return v;
}

/** NIF português com dígito de controlo válido, ou NIF estrangeiro com prefixo de país. */
export function isValidNif(s: string | null | undefined): boolean {
  const n = normalizeNif(s);
  if (/^[A-Z]{2}[A-Z0-9]{2,13}$/.test(n)) return true;
  if (!/^\d{9}$/.test(n)) return false;
  let total = 0;
  for (let i = 0; i < 8; i++) total += Number(n[i]) * (9 - i);
  let check = 11 - (total % 11);
  if (check >= 10) check = 0;
  return check === Number(n[8]);
}
