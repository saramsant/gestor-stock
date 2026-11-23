// Fase R1 — códigos provisórios, PIN antigo recusado, código expirado, funcionário novo.
import { BASE, browser, check, finish, login, newPage, sql, stepUp, typePinPad } from "./lib.mjs";

/** Lê a lista de códigos da janela («nome» → «código»). */
async function readCodes(page) {
  const dialog = page.getByRole("dialog");
  await dialog.getByText(/Mostrado só agora/).waitFor({ timeout: 20000 });
  const out = {};
  for (const li of await dialog.locator("li").all()) {
    out[(await li.locator("span.block.truncate").innerText()).trim()] = (
      await li.locator("span.font-mono").innerText()
    ).trim();
  }
  return out;
}

let codes = {};
{
  const { ctx, page } = await newPage();
  await login(page, "135790");
  await page.waitForURL(/\/inicio/, { timeout: 20000 });
  await page.goto(`${BASE}/gestao/funcionarios`, { waitUntil: "networkidle" });
  await page.getByText("PIN pessoal definido").first().waitFor({ timeout: 20000 });
  check("1a ecrã de funcionários mostra o estado do acesso", true);
  await page.getByRole("button", { name: "Códigos para todos" }).click();
  await page.getByRole("button", { name: "Gerar códigos" }).click();
  await stepUp(page);
  codes = await readCodes(page);
  check(
    "1b códigos gerados para os 3 funcionários ativos",
    Object.keys(codes).length === 3,
    Object.keys(codes).sort().join(", "),
  );
  check(
    "1c códigos de 6 dígitos e diferentes",
    Object.values(codes).every((c) => /^\d{6}$/.test(c)) &&
      new Set(Object.values(codes)).size === 3,
  );
  check(
    "1d aviso de que o próprio acesso mudou",
    await page.getByText(/O seu acesso também mudou/).isVisible(),
  );
  check(
    "1e base: todos com PIN por mudar e validade de 72 h",
    sql(
      "select count(*) from staff where active and must_change_pin and pin_provisional_expires_at between now() + interval '71 hours' and now() + interval '73 hours'",
    ) === "3",
  );
  await page.getByRole("button", { name: "Fechar" }).click();
  await page.waitForURL(/\/login/, { timeout: 20000 });
  check("1f ao fechar a lista, a sessão do responsável termina", true);
  await ctx.close();
}
{
  const { ctx, page } = await newPage();
  await login(page, "246802");
  await page.getByText("PIN incorreto.").waitFor({ timeout: 20000 });
  check("2a PIN antigo da auxiliar recusado", true);
  await login(page, codes["Ana Auxiliar"]);
  await page.waitForURL(/alterar-pin/, { timeout: 20000 });
  check("2b código provisório leva a /alterar-pin", true);
  await typePinPad(page, codes["Ana Auxiliar"], "Seguinte"); // R5: confirma o código provisório
  await typePinPad(page, "112233", "Seguinte");
  await typePinPad(page, "112233", "Guardar");
  await page.waitForURL(/\/saida/, { timeout: 20000 });
  check("2c depois de escolher o PIN, a auxiliar entra no seu ecrã", true);
  check(
    "2d base: PIN pessoal, sem validade provisória",
    sql(
      "select count(*) from staff where name='Ana Auxiliar' and not must_change_pin and pin_provisional_expires_at is null",
    ) === "1",
  );
  await page.getByText("Maria Silva").click();
  await page.getByText("Creme Barreira 200 ml").click();
  await page.getByRole("button", { name: "Seguinte" }).click();
  await page.getByRole("button", { name: "Confirmar saída" }).click();
  await page.getByText("Saída registada").waitFor({ timeout: 20000 });
  check(
    "2e saída para utente funciona",
    sql(
      "select count(*) from stock_movements where type='saida' and staff_id='00000000-0000-0000-0000-000000000002'",
    ) === "1",
  );
  await ctx.close();
}
{
  sql(
    "update staff set pin_provisional_expires_at = now() - interval '1 minute' where name = 'Carlos Cozinha'",
  );
  const { ctx, page } = await newPage();
  await login(page, codes["Carlos Cozinha"]);
  await page.getByText(/código provisório expirou/).waitFor({ timeout: 20000 });
  check("3a código provisório expirado recusado com mensagem própria", true);
  await ctx.close();
}
{
  const { ctx, page } = await newPage();
  await login(page, codes["Administrador"]);
  await page.waitForURL(/alterar-pin/, { timeout: 20000 });
  await typePinPad(page, codes["Administrador"], "Seguinte"); // R5: confirma o código provisório
  await typePinPad(page, "975310", "Seguinte");
  await typePinPad(page, "975310", "Guardar");
  await page.waitForURL(/\/inicio/, { timeout: 20000 });
  check("4a administrador escolhe o PIN e volta à gestão", true);
  await page.goto(`${BASE}/gestao/funcionarios`, { waitUntil: "networkidle" });
  await page.getByText("Código provisório expirado").waitFor({ timeout: 20000 });
  check("4b o ecrã mostra o código expirado do Carlos", true);
  await page
    .locator("tr", { hasText: "Carlos Cozinha" })
    .getByRole("button", { name: "Gerar código provisório" })
    .click();
  await page.getByRole("button", { name: "Gerar código" }).click();
  await stepUp(page);
  const one = await readCodes(page);
  check("4c código novo só para o Carlos", Object.keys(one).join() === "Carlos Cozinha");
  await page.getByRole("button", { name: "Fechar" }).click();
  await page.getByText(/Mostrado só agora/).waitFor({ state: "detached", timeout: 10000 });
  check(
    "4d fechar a lista de outra pessoa não termina a sessão",
    page.url().includes("/gestao/funcionarios"),
  );
  await page.getByRole("button", { name: "Novo funcionário" }).click();
  await page.getByLabel("Nome").fill("Bruno Teste");
  await page.getByRole("button", { name: "Guardar" }).click();
  await stepUp(page);
  const created = await readCodes(page);
  check(
    "4e funcionário novo recebe código provisório gerado pelo servidor",
    /^\d{6}$/.test(created["Bruno Teste"] ?? ""),
  );
  await page.getByRole("button", { name: "Fechar" }).click();
  await ctx.close();
  const p2 = await newPage();
  await login(p2.page, one["Carlos Cozinha"]);
  await p2.page.waitForURL(/alterar-pin/, { timeout: 20000 });
  check("4f o código novo do Carlos dá acesso (para escolher o PIN)", true);
  await p2.ctx.close();
}
await browser.close();
process.exit(finish() ? 1 : 0);
