// Fase R3 — unidade explícita na fatura, anulação com stock negativo, inventário durante saídas, funcionários, NIF.
import {
  BASE,
  FIXTURES,
  browser,
  check,
  dialogs,
  finish,
  login,
  mock,
  newPage,
  sql,
  stepUp,
  stock,
} from "./lib.mjs";

await mock({
    clearLog: true,
  reply: {
    supplier_name: "Makro Portugal",
    supplier_nif: "500000000",
    invoice_number: "FT R3/1",
    invoice_date: "2026-11-18",
    total_amount: 19.68,
    items: [
      {
        description: "LIXÍVIA 5 L GARRAFÃO",
        quantity: 2,
        unit: "fardo",
        unit_price: 8,
        total_price: 16,
      },
    ],
  },
});
let invoiceId;
{
  const { ctx, page } = await newPage();
  await login(page, "135790");
  await page.waitForURL(/\/inicio/, { timeout: 30000 });
  await page.goto(`${BASE}/gestao/faturas`, { waitUntil: "networkidle" });
  await page.getByLabel("PDF ou imagem da fatura").setInputFiles(`${FIXTURES}fatura-sem-qr.pdf`);
  await page.getByText("Detalhe da fatura").waitFor({ timeout: 60000 });
  await page.getByLabel("Unidade").waitFor({ timeout: 20000 });
  invoiceId = sql("select id from invoices where invoice_number = 'FT R3/1'");
  check(
    "1a fatura criada e linha associada à Lixívia pelo nome",
    sql(
      `select count(*) from invoice_items i join products p on p.id = i.product_id where i.invoice_id = '${invoiceId}' and p.name = 'Lixívia 5 L'`,
    ) === "1",
  );
  await page.getByLabel("Unidade").selectOption({ label: "garrafão 5 L (stock)" });
  await page.locator('select:has(option[value="confirmado"])').selectOption("confirmado");
  await page.getByLabel("PIN do responsável").fill("135790");
  await page.getByRole("button", { name: "Confirmar entradas" }).click();
  await page.getByText(/Fatura confirmada/).waitFor({ timeout: 30000 });
  check(
    "1b unidade de stock escolhida no ecrã: entram 2 garrafões (não 2 × 4)",
    stock("Lixívia 5 L") === 2,
    `stock ${stock("Lixívia 5 L")}`,
  );
  check(
    "1c movimento com a unidade de stock",
    sql(`select input_unit from stock_movements where invoice_id = '${invoiceId}'`) ===
      "garrafão 5 L",
  );
  await ctx.close();
}
{
  const { ctx, page } = await newPage();
  await login(page, "246802");
  await page.waitForURL(/\/saida/, { timeout: 30000 });
  await page.goto(`${BASE}/limpeza`, { waitUntil: "networkidle" });
  await page.getByText("Lixívia 5 L").click();
  await page.getByRole("button", { name: "Seguinte" }).click();
  await page.getByRole("button", { name: "Sem zona" }).click();
  await page.getByRole("button", { name: "Confirmar saída" }).click();
  await page.getByText("Saída registada").waitFor({ timeout: 20000 });
  check("2a saída de 1 garrafão (stock 1)", stock("Lixívia 5 L") === 1);
  await ctx.close();
}
{
  const { ctx, page } = await newPage();
  await login(page, "135790");
  await page.waitForURL(/\/inicio/, { timeout: 30000 });
  await page.goto(`${BASE}/gestao/faturas`, { waitUntil: "networkidle" });
  await page.getByText("FT R3/1").first().click();
  await page.getByText("Detalhe da fatura").waitFor({ timeout: 20000 });
  const ch0 = Number(sql("select count(*) from step_up_challenges where action = 'cancel_invoice'"));
  dialogs.length = 0;
  await page.getByRole("button", { name: "Anular" }).first().click();
  await stepUp(page);
  await page.getByText("Fatura anulada").waitFor({ timeout: 30000 });
  const neg = dialogs.find((m) => m.includes("deixa stock negativo"));
  check(
    "3a aviso de stock negativo com o produto",
    !!neg && /Lixívia 5 L: fica com -1 garrafão 5 L/.test(neg),
    neg?.split("\n")[1],
  );
  check(
    "3b fatura anulada; stock da lixívia fica −1",
    sql(`select status from invoices where id = '${invoiceId}'`) === "anulada" &&
      stock("Lixívia 5 L") === -1,
  );
  check(
    "3c o estorno regista que o stock negativo foi aceite",
    sql(
      `select count(*) from stock_movements where invoice_id = '${invoiceId}' and note like '%stock negativo aceite%'`,
    ) === "1",
  );
  check(
    "3d só foi pedida uma confirmação",
    Number(sql("select count(*) from step_up_challenges where action = 'cancel_invoice'")) - ch0 === 1,
  );
  await ctx.close();
}
{
  const { ctx, page } = await newPage();
  await login(page, "135790");
  await page.waitForURL(/\/inicio/, { timeout: 30000 });
  await page.goto(`${BASE}/gestao/inventario`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Nova contagem" }).click();
  await page.getByLabel("Armazém").selectOption({ label: "Alimentar" });
  await page.getByRole("button", { name: "Iniciar" }).click();
  await page.getByText(/Contagem · Alimentar/).waitFor({ timeout: 20000 });
  check(
    "4a contagem iniciada",
    sql("select count(*) from inventory_counts where closed_at is null") === "1",
  );
  const k = await newPage();
  await login(k.page, "369258");
  await k.page.waitForURL(/\/cozinha/, { timeout: 30000 });
  await k.page.getByText("Arroz Carolino").click();
  await k.page.getByRole("button", { name: "Adicionar" }).click();
  await k.page.getByRole("button", { name: "Rever e confirmar" }).click();
  await k.page.getByRole("button", { name: "Confirmar saída" }).click();
  await k.page.getByText("Saída registada").waitFor({ timeout: 20000 });
  await k.ctx.close();
  const row = page.locator("tr", { hasText: "Arroz Carolino" });
  await row.locator("input").fill("99");
  await row.locator("input").press("Enter");
  await page.waitForTimeout(1500);
  check(
    "4b contados 99 kg depois da saída de 1: diferença 0",
    Number(
      sql(
        "select difference from inventory_count_lines l join products p on p.id=l.product_id where p.name='Arroz Carolino'",
      ),
    ) === 0,
  );
  await page.getByRole("button", { name: "Fechar e acertar stock" }).click();
  await page.getByRole("button", { name: "Fechar e acertar" }).click();
  await stepUp(page);
  await page
    .getByText(/Inventário fechado: 1 produtos contados, 0 acertos/)
    .waitFor({ timeout: 20000 });
  check(
    "4c fecho sem acertos; arroz fica 99",
    stock("Arroz Carolino") === 99,
    `stock ${stock("Arroz Carolino")}`,
  );
  await ctx.close();
}
{
  const { ctx, page } = await newPage();
  await login(page, "135790");
  await page.waitForURL(/\/inicio/, { timeout: 30000 });
  await page.goto(`${BASE}/gestao/funcionarios`, { waitUntil: "networkidle" });
  await page
    .locator("tr", { hasText: "Ana Auxiliar" })
    .getByRole("button", { name: "Editar" })
    .click();
  await page.getByLabel("Cozinha").click();
  await page.getByRole("button", { name: "Guardar" }).click();
  await stepUp(page);
  await page.getByText("Funcionário atualizado").waitFor({ timeout: 20000 });
  check(
    "5a perfil acrescentado à auxiliar (com código da app autenticadora)",
    sql(
      "select string_agg(r.role::text, ',' order by r.role) from user_roles r join staff s on s.id=r.staff_id where s.name='Ana Auxiliar'",
    ) === "auxiliar,cozinha",
  );
  await page.goto(`${BASE}/gestao/fornecedores`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Novo fornecedor" }).click();
  await page.getByLabel("Nome").fill("Fornecedor R3");
  await page.getByLabel("NIF").fill("PT 123 456 789");
  await page.getByRole("button", { name: "Guardar" }).click();
  await page.getByText("Fornecedor guardado").waitFor({ timeout: 20000 });
  check(
    "5b NIF com prefixo PT aceite e guardado normalizado",
    sql("select nif from suppliers where name='Fornecedor R3'") === "123456789",
  );
  await page.getByRole("button", { name: "Novo fornecedor" }).click();
  await page.getByLabel("Nome").fill("Fornecedor Repetido");
  await page.getByLabel("NIF").fill("123456789");
  await page.getByRole("button", { name: "Guardar" }).click();
  await page.getByText(/Já existe o fornecedor «Fornecedor R3»/).waitFor({ timeout: 20000 });
  check("5c NIF repetido recusado com mensagem clara", true);
  await ctx.close();
}
await browser.close();
process.exit(finish() ? 1 : 0);
