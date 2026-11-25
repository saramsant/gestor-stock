// Utilitários comuns dos testes E2E.
import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const BASE = process.env.E2E_BASE || "http://localhost:5310";
export const MOCK = "http://127.0.0.1:5398";
export const FIXTURES = new URL("./fixtures/", import.meta.url).pathname;

const DB = execSync("docker ps --format '{{.Names}}' | grep '^supabase_db_' | head -1")
  .toString()
  .trim();
if (!DB) throw new Error("Supabase local não está a correr (npx supabase@2 start)");
/** SQL na base LOCAL (como postgres). */
export const sql = (q) =>
  execSync(`docker exec -i ${DB} psql -U postgres -At`, { input: q }).toString().trim();
export const stock = (name) =>
  Number(
    sql(
      `select coalesce(sum(m.quantity),0) from stock_movements m join products p on p.id=m.product_id where p.name='${name}'`,
    ),
  );

const results = [];
export const check = (name, ok, detail = "") => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
};
export function finish() {
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} verificações passaram`);
  return failed;
}

/** Chromium já instalado (Playwright) ou E2E_CHROMIUM. */
function chromiumPath() {
  if (process.env.E2E_CHROMIUM) return process.env.E2E_CHROMIUM;
  const cache = join(homedir(), "Library/Caches/ms-playwright");
  const dirs = existsSync(cache)
    ? readdirSync(cache)
        .filter((d) => d.startsWith("chromium_headless_shell-"))
        .sort()
        .reverse()
    : [];
  for (const d of dirs) {
    for (const sub of [
      "chrome-headless-shell-mac-arm64",
      "chrome-headless-shell-mac-x64",
      "chrome-headless-shell-linux64",
    ]) {
      const p = join(cache, d, sub, "chrome-headless-shell");
      if (existsSync(p)) return p;
    }
  }
  throw new Error(
    "Chromium não encontrado: defina E2E_CHROMIUM ou corra `npx playwright install chromium-headless-shell`",
  );
}

export const browser = await chromium.launch({ executablePath: chromiumPath() });
/** Mensagens das janelas window.confirm (aceites automaticamente). */
export const dialogs = [];

export async function newPage() {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  page.on("pageerror", (e) => console.log("  [pageerror]", e.message));
  page.on("dialog", (d) => {
    dialogs.push(d.message());
    d.accept();
  });
  return { ctx, page };
}

/**
 * Entra com número de funcionário + código. Sem `number`, usa o número de quem tem esse
 * código na base local (ou o 1, para testar códigos errados).
 */
export async function login(page, pin, number) {
  const n =
    number ??
    (Number(
      sql(`select employee_number from staff where pin_hash = extensions.crypt('${pin}', pin_hash) limit 1`),
    ) ||
      1);
  await page.goto(`${BASE}/login`, { waitUntil: "networkidle" });
  for (const d of String(n)) await page.getByRole("button", { name: d, exact: true }).click();
  await page.getByRole("button", { name: "Seguinte" }).click();
  for (const d of pin) await page.getByRole("button", { name: d, exact: true }).click();
  await page.getByRole("button", { name: "Entrar" }).click();
}

export async function typePinPad(page, pin, submit) {
  for (const d of pin) await page.getByRole("button", { name: d, exact: true }).click();
  await page.getByRole("button", { name: submit }).click();
}

export const mock = async (body) =>
  fetch(`${MOCK}/control`, { method: "POST", body: JSON.stringify(body) }).then((r) => r.text());
export const claudeLog = async () => (await fetch(`${MOCK}/log`)).json();

/** Segredo da app autenticadora do Administrador (seed.sh). */
export const TOTP_SECRET_HEX = "3132333435363738393031323334353637383930";

/** Código TOTP (RFC 6238, SHA-1, 6 dígitos, 30 s) para um passo. */
export function totpCode(secretHex, step) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = createHmac("sha1", Buffer.from(secretHex, "hex")).update(msg).digest();
  const o = h[19] & 15;
  const bin = ((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(bin % 1_000_000).padStart(6, "0");
}

/** Base32 (RFC 4648) → hexadecimal, para o segredo mostrado na associação. */
export function base32ToHex(b32) {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const c of b32.replace(/[\s=]/g, "").toUpperCase()) bits += A.indexOf(c).toString(2).padStart(5, "0");
  let hex = "";
  for (let i = 0; i + 8 <= bits.length; i += 8) hex += parseInt(bits.slice(i, i + 8), 2).toString(16).padStart(2, "0");
  return hex;
}

/**
 * Próximo código aceite: a base recusa passos já usados (last_step), por isso usa
 * o primeiro passo depois do último, dentro da janela de ±30 s (espera se for preciso).
 */
export async function nextTotp(page, staffName = "Administrador", secretHex = TOTP_SECRET_HEX) {
  for (let i = 0; i < 40; i++) {
    const last = Number(
      sql(`select t.last_step from staff_totp t join staff s on s.id = t.staff_id where s.name = '${staffName}'`) || 0,
    );
    const now = Math.floor(Date.now() / 30000);
    const step = Math.max(now - 1, last + 1);
    if (step <= now + 1) return totpCode(secretHex, step);
    await page.waitForTimeout(1000);
  }
  throw new Error("sem código TOTP disponível");
}

/** Preenche o código de confirmação (calculado como a app autenticadora). */
export async function stepUp(page) {
  await page.getByText("Confirmar com código").waitFor({ timeout: 20000 });
  const input = page.getByLabel("Código de confirmação");
  await input.waitFor({ timeout: 20000 });
  await page.waitForFunction(() => {
    const el = document.querySelector('input[aria-label="Código de confirmação"]');
    return el && !el.disabled;
  }, null, { timeout: 20000 });
  await input.fill(await nextTotp(page));
  await page.getByRole("button", { name: "Confirmar", exact: true }).click();
  await page.getByText("Confirmar com código").waitFor({ state: "detached", timeout: 20000 });
}

/** Chave pública do Supabase local (para pedidos diretos à API com a sessão do browser). */
export const PUBLISHABLE_KEY = execSync(
  '. ./local-env.sh >/dev/null && printf %s "$SUPABASE_PUBLISHABLE_KEY"',
  {
    shell: "/bin/sh",
    cwd: new URL(".", import.meta.url).pathname,
  },
).toString();

/** Pedido à API do Supabase (PostgREST) com a sessão do browser. */
export async function rest(page, path) {
  return page.evaluate(
    async ({ path, key }) => {
      const k = Object.keys(localStorage).find((x) => x.endsWith("-auth-token"));
      const token = JSON.parse(localStorage.getItem(k)).access_token;
      const r = await fetch(`http://127.0.0.1:54321/rest/v1/${path}`, {
        headers: { Authorization: `Bearer ${token}`, apikey: key },
      });
      return { status: r.status, body: await r.json().catch(() => null) };
    },
    { path, key: PUBLISHABLE_KEY },
  );
}
