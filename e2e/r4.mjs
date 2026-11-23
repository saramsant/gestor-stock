// Fase R4 — custo médio ponderado nos relatórios, faturas anuladas fora dos preços,
// regra única de «abaixo do mínimo», mensagem e nota das temperaturas.
import {
  BASE,
  FIXTURES,
  browser,
  check,
  finish,
  login,
  mock,
  newPage,
  sql,
  stepUp,
} from "./lib.mjs";

// Dados: creme a 3,20 €, arroz a 1,10 €/kg (custo médio inicial, ver seed.sh)
check(
  "0a custo médio inicial calculado a partir das entradas",
  sql("select avg_cost from products where name='Creme Barreira 200 ml'") === "3.200000" &&
    sql("select avg_cost from products where name='Arroz Carolino'") === "1.100000",
);

// 1) Saídas: creme para a utente (2) e arroz pela cozinha (1)
{
  const { ctx, page } = await newPage();
  await login(page, "246802");
  await page.waitForURL(/\/saida/, { timeout: 30000 });
  await page.getByText("Maria Silva").click();
  await page.getByText("Creme Barreira 200 ml").click();
  await page
    .getByRole("button", { name: "Aumentar" })
    .click()
    .catch(() => {});
  await page.getByRole("button", { name: "Seguinte" }).click();
  await page.getByRole("button", { name: "Confirmar saída" }).click();
  await page.getByText("Saída registada").waitFor({ timeout: 20000 });
  await ctx.close();
}
const cremeQty = Number(
  sql(
    "select -sum(quantity) from stock_movements m join products p on p.id=m.product_id where p.name='Creme Barreira 200 ml' and type='saida'",
  ),
);
check(
  "1a saída valorizada ao custo médio (unit_cost = 3,20)",
  sql(
    "select unit_cost from stock_movements m join products p on p.id=m.product_id where p.name='Creme Barreira 200 ml' and type='saida'",
  ) === "3.200000",
);
{
  const { ctx, page } = await newPage();
  await login(page, "369258");
  await page.waitForURL(/\/cozinha/, { timeout: 30000 });
  await page.getByText("Arroz Carolino").click();
  await page.getByRole("button", { name: "Adicionar" }).click();
  await page.getByRole("button", { name: "Rever e confirmar" }).click();
  await page.getByRole("button", { name: "Confirmar saída" }).click();
  await page.getByText("Saída registada").waitFor({ timeout: 20000 });
  await ctx.close();
}

// 2) Relatórios de consumo com custo (antes era sempre 0 €)
const money = (n) =>
  new Intl.NumberFormat("pt-PT", {
    style: "currency",
    currency: "EUR",
    maximumFractionDigits: 4,
  }).format(n);
{
  const { ctx, page } = await newPage();
  await login(page, "135790");
  await page.waitForURL(/\/inicio/, { timeout: 30000 });
  await page.goto(`${BASE}/gestao/relatorios`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: /Consumo por utente/ }).click();
  const creme = money(cremeQty * 3.2);
  await page.getByText(creme).first().waitFor({ timeout: 20000 });
  check("2a consumo por utente mostra o custo", true, `${cremeQty} × 3,20 = ${creme}`);
  await page.getByRole("button", { name: /Consumo por produto/ }).click();
  await page
    .locator("tr", { hasText: "Arroz Carolino" })
    .getByText(money(1.1))
    .waitFor({ timeout: 20000 });
  check("2b consumo por produto mostra o custo do arroz (1 kg × 1,10)", true);

  // 3) Fatura confirmada aparece nos preços; anulada deixa de aparecer
  await mock({
    clearWa: true,
    clearLog: true,
    reply: {
      supplier_name: "Makro Portugal",
      supplier_nif: "500000000",
      invoice_number: "FT R4/1",
      invoice_date: "2026-11-20",
      total_amount: 9.84,
      items: [
        {
          description: "LIXÍVIA 5 L GARRAFÃO",
          quantity: 1,
          unit: "fardo",
          unit_price: 8,
          total_price: 8,
        },
      ],
    },
  });
  await page.goto(`${BASE}/gestao/faturas`, { waitUntil: "networkidle" });
  await page.getByLabel("PDF ou imagem da fatura").setInputFiles(`${FIXTURES}fatura-sem-qr.pdf`);
  await page.getByText("Detalhe da fatura").waitFor({ timeout: 60000 });
  await page.getByLabel("Unidade").waitFor({ timeout: 20000 });
  await page.locator('select:has(option[value="confirmado"])').selectOption("confirmado");
  await page.getByLabel("PIN do responsável").fill("135790");
  await page.getByRole("button", { name: "Confirmar entradas" }).click();
  await page.getByText(/Fatura confirmada/).waitFor({ timeout: 30000 });
  check(
    "3a custo médio da lixívia = 8 € / 4 garrafões = 2,00",
    sql("select avg_cost from products where name='Lixívia 5 L'") === "2.000000",
  );

  await page.goto(`${BASE}/gestao/relatorios`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: /Preços por fornecedor/ }).click();
  await page.locator("tr", { hasText: "Makro Portugal" }).first().waitFor({ timeout: 20000 });
  check("3b fatura confirmada aparece nos preços por fornecedor", true);

  await page.goto(`${BASE}/gestao/faturas`, { waitUntil: "networkidle" });
  await page.getByText("FT R4/1").first().click();
  await page.getByText("Detalhe da fatura").waitFor({ timeout: 20000 });
  await page.getByRole("button", { name: "Anular" }).first().click();
  await stepUp(page);
  await page.getByText("Fatura anulada").waitFor({ timeout: 30000 });
  await page.goto(`${BASE}/gestao/relatorios`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: /Preços por fornecedor/ }).click();
  await page.waitForTimeout(1500);
  check(
    "3c depois de anulada, a fatura sai dos preços por fornecedor (M2)",
    (await page.locator("tr", { hasText: "Makro Portugal" }).count()) === 0,
  );

  // 4) Painel: «abaixo do mínimo» só com mínimo definido (B6)
  sql("update products set min_stock = 0 where name = 'Água 1,5 L'");
  await page.goto(`${BASE}/gestao`, { waitUntil: "networkidle" });
  const lowList = page.locator("section", { hasText: "Stock abaixo do mínimo" });
  await lowList.getByText("Fralda Adulto Tamanho M").waitFor({ timeout: 20000 });
  check("4a produto sem stock e com mínimo aparece", true);
  check(
    "4b produto com mínimo 0 não aparece",
    (await lowList.getByText("Água 1,5 L").count()) === 0,
  );
  await ctx.close();
}

// 5) Temperatura fora dos limites: mensagem segue o servidor; nota fica na descrição da NC (B10, B11)
{
  const { ctx, page } = await newPage();
  await login(page, "369258");
  await page.waitForURL(/\/cozinha/, { timeout: 30000 });
  await page.goto(`${BASE}/temperaturas`, { waitUntil: "networkidle" });
  await page.getByText("Frigorífico cozinha").click();
  await page.getByLabel("Temperatura em graus").fill("9");
  await page.getByPlaceholder("Ação tomada (recomendado)").fill("Porta ficou aberta");
  await page.getByRole("button", { name: "Guardar temperatura" }).click();
  await page.getByText(/fora dos limites. Não conformidade registada/).waitFor({ timeout: 20000 });
  check("5a aviso de temperatura fora dos limites", true);
  check(
    "5b nota na descrição da NC; ação corretiva vazia",
    sql(
      "select count(*) from haccp_non_conformities where description like 'Frigorífico cozinha: 9°C%— Nota: Porta ficou aberta' and corrective_action is null",
    ) === "1",
  );
  await ctx.close();
}
await browser.close();
process.exit(finish() ? 1 : 0);
