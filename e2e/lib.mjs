// Utilitários comuns dos testes E2E.
import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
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

export async function login(page, pin) {
  await page.goto(`${BASE}/login`, { waitUntil: "networkidle" });
  for (const d of pin) await page.getByRole("button", { name: d, exact: true }).click();
  await page.getByRole("button", { name: "Entrar" }).click();
}

export async function typePinPad(page, pin, submit) {
  for (const d of pin) await page.getByRole("button", { name: d, exact: true }).click();
  await page.getByRole("button", { name: submit }).click();
}

export const mock = async (body) =>
  fetch(`${MOCK}/control`, { method: "POST", body: JSON.stringify(body) }).then((r) => r.text());
export const waLog = async () => (await fetch(`${MOCK}/wa-log`)).json();
export const claudeLog = async () => (await fetch(`${MOCK}/log`)).json();

/** Preenche o código de confirmação (lido no WhatsApp simulado). */
export async function stepUp(page) {
  await page.getByText("Confirmar com código").waitFor({ timeout: 20000 });
  await page.getByText(/Código enviado para/).waitFor({ timeout: 20000 });
  const code = (await waLog()).at(-1)?.code;
  await page.getByLabel("Código de confirmação").fill(code);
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
