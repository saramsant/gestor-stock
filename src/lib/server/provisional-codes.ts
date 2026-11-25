/**
 * Códigos provisórios guardados cifrados (AES-GCM) para o responsável os poder voltar a ver
 * enquanto não forem usados. Só corre no servidor.
 *
 * A chave deriva (HKDF-SHA-256) da chave secreta do Supabase, que nunca está na base de dados:
 * quem tiver só uma cópia da base não consegue ler os códigos. Se a chave secreta mudar, os
 * códigos guardados deixam de se poder mostrar (gera-se um novo). Os PINs pessoais nunca são
 * guardados assim: só como hash irreversível.
 */

let keyPromise: Promise<CryptoKey> | null = null;

function key(): Promise<CryptoKey> {
  if (!keyPromise) {
    const secret = process.env["SUPABASE_SERVICE_ROLE_KEY"];
    if (!secret) throw new Error("SUPABASE_SERVICE_ROLE_KEY em falta");
    keyPromise = crypto.subtle
      .importKey("raw", new TextEncoder().encode(secret), "HKDF", false, ["deriveKey"])
      .then((base) =>
        crypto.subtle.deriveKey(
          {
            name: "HKDF",
            hash: "SHA-256",
            salt: new TextEncoder().encode("gestao-stocks"),
            info: new TextEncoder().encode("codigos-provisorios-v1"),
          },
          base,
          { name: "AES-GCM", length: 256 },
          false,
          ["encrypt", "decrypt"],
        ),
      );
  }
  return keyPromise;
}

const toB64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** Cifra ligada ao funcionário (o código de uma pessoa não serve, copiado, para outra). */
export async function encryptCode(staffId: string, code: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(staffId) },
      await key(),
      new TextEncoder().encode(code),
    ),
  );
  return `v1:${toB64(iv)}:${toB64(ct)}`;
}

export async function decryptCode(staffId: string, enc: string): Promise<string | null> {
  const [v, iv, ct] = enc.split(":");
  if (v !== "v1" || !iv || !ct) return null;
  try {
    const pt = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: fromB64(iv), additionalData: new TextEncoder().encode(staffId) },
      await key(),
      fromB64(ct),
    );
    return new TextDecoder().decode(pt);
  } catch {
    return null;
  }
}

/** Guarda os códigos acabados de gerar (um falhanço não impede a entrega: o código já foi mostrado). */
export async function storeProvisionalCodes(codes: Array<{ staffId: string; code: string }>) {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  for (const c of codes) {
    const { error } = await supabaseAdmin.rpc("store_provisional_code", {
      _staff_id: c.staffId,
      _enc: await encryptCode(c.staffId, c.code),
    });
    if (error) console.error("store_provisional_code falhou", error.message);
  }
}
