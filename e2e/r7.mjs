// Número de funcionário na entrada; código provisório escondido, mostrado com o PIN do responsável;
// o PIN pessoal nunca é mostrado.
import { BASE, browser, check, finish, login, newPage, sql, stepUp, typePinPad } from "./lib.mjs";

let code = "";
{
  const { ctx, page } = await newPage();
  await login(page, "135790", 1);
  await page.waitForURL(/\/inicio/, { timeout: 20000 });
  await page.goto(`${BASE}/gestao/funcionarios`, { waitUntil: "networkidle" });
  await page.getByTestId("staff-number").first().waitFor({ timeout: 20000 });
  const numbers = await page.getByTestId("staff-number").allInnerTexts();
  check("1a lista mostra os números de funcionário", numbers.join(",") === "1,2,3", numbers.join(","));
  check(
    "1b quem tem PIN pessoal não tem «Mostrar»",
    (await page.getByRole("button", { name: "Mostrar" }).count()) === 0 &&
      (await page.getByText("PIN pessoal definido").count()) === 3,
  );

  // Código provisório novo para a Ana
  await page
    .locator("tr", { hasText: "Ana Auxiliar" })
    .getByRole("button", { name: "Gerar código provisório" })
    .click();
  await page.getByRole("button", { name: "Gerar código" }).click();
  await stepUp(page);
  const li = page.getByRole("dialog").locator("li").first();
  await li.waitFor({ timeout: 20000 });
  code = (await li.getAttribute("data-code")) ?? "";
  check("1c código entregue com o número da Ana", (await li.getAttribute("data-number")) === "2" && /^\d{6}$/.test(code));
  check(
    "1d na base fica só cifrado",
    sql("select provisional_code_enc like 'v1:%' and provisional_code_enc not like '%" + code + "%' from staff where name='Ana Auxiliar'") === "t",
  );
  await page.getByRole("button", { name: "Fechar" }).click();

  // Escondido na lista; «Mostrar» pede o PIN do responsável
  const row = page.locator("tr", { hasText: "Ana Auxiliar" });
  await row.getByText("••••••").waitFor({ timeout: 20000 });
  await row.getByRole("button", { name: "Mostrar" }).click();
  await page.getByLabel("O meu PIN").fill("000000");
  await page.getByRole("button", { name: "Mostrar código" }).click();
  await page.getByText("PIN incorreto.").waitFor({ timeout: 20000 });
  check("2a PIN do responsável errado: não mostra", (await page.getByTestId("revealed-code").count()) === 0);
  await page.getByLabel("O meu PIN").fill("135790");
  await page.getByRole("button", { name: "Mostrar código" }).click();
  await page.getByTestId("revealed-code").waitFor({ timeout: 20000 });
  check("2b com o PIN certo mostra o código", (await page.getByTestId("revealed-code").innerText()).trim() === code);
  check(
    "2c consulta fica no registo de atividade",
    sql("select count(*) from access_logs where action='provisional_code_viewed'") === "1",
  );
  await ctx.close();
}

// A Ana entra com o número 2 e o código, e escolhe o PIN
{
  const { ctx, page } = await newPage();
  await login(page, code, 3);
  await page.getByText("Número de funcionário ou código incorreto.").waitFor({ timeout: 20000 });
  check("3a código certo com o número de outra pessoa: recusado", true);
  await login(page, code, 2);
  await page.waitForURL(/alterar-pin/, { timeout: 20000 });
  await typePinPad(page, code, "Seguinte");
  await typePinPad(page, "343434", "Seguinte");
  await typePinPad(page, "343434", "Guardar");
  await page.getByText("PIN alterado com sucesso").waitFor({ timeout: 20000 });
  check(
    "3b ao escolher o PIN, o código guardado desaparece",
    sql("select provisional_code_enc is null and not must_change_pin from staff where name='Ana Auxiliar'") === "t",
  );
  await ctx.close();
}
{
  const { ctx, page } = await newPage();
  await login(page, "135790", 1);
  await page.waitForURL(/\/inicio/, { timeout: 20000 });
  await page.goto(`${BASE}/gestao/funcionarios`, { waitUntil: "networkidle" });
  const row = page.locator("tr", { hasText: "Ana Auxiliar" });
  await row.getByText("PIN pessoal definido").waitFor({ timeout: 20000 });
  check("3c o PIN pessoal da Ana não se pode mostrar", (await row.getByRole("button", { name: "Mostrar" }).count()) === 0);
  await ctx.close();
}

await browser.close();
process.exit(finish() ? 1 : 0);
