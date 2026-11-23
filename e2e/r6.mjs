// Exportação para a contabilidade — base sem dados de exemplo, fatura confirmada, Excel, bloqueio.
import { readFileSync } from "node:fs";
import * as XLSX from "../node_modules/xlsx/xlsx.mjs";
import { BASE, FIXTURES, browser, check, finish, login, mock, newPage, sql } from "./lib.mjs";

const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Lisbon" }).format(new Date());

await mock({
  clearWa: true, clearLog: true,
  reply: { supplier_name: "Makro Portugal", supplier_nif: "500000000", invoice_number: "FT CONT/1", invoice_date: "2026-10-15", total_amount: 9.84,
    items: [{ description: "LIXÍVIA 5 L GARRAFÃO", quantity: 1, unit: "fardo", unit_price: 8, total_price: 8 }] },
});

const { ctx, page } = await newPage();
await login(page, "135790");
await page.waitForURL(/\/inicio/, { timeout: 30000 });

// 1) Fatura confirmada (data de outubro)
await page.goto(`${BASE}/gestao/faturas`, { waitUntil: "networkidle" });
await page.getByLabel("PDF ou imagem da fatura").setInputFiles(`${FIXTURES}fatura-sem-qr.pdf`);
await page.getByText("Detalhe da fatura").waitFor({ timeout: 60000 });
await page.getByLabel("Unidade").waitFor({ timeout: 20000 });
await page.locator('select:has(option[value="confirmado"])').selectOption("confirmado");
await page.getByLabel("PIN do responsável").fill("135790");
await page.getByRole("button", { name: "Confirmar entradas" }).click();
await page.getByText(/Fatura confirmada/).waitFor({ timeout: 30000 });
const invoiceId = sql("select id from invoices where invoice_number = 'FT CONT/1'");
check("1a fatura confirmada", sql(`select status from invoices where id='${invoiceId}'`) === "confirmada");

// 2) Pré-visualização e exportação
await page.goto(`${BASE}/gestao/exportacao`, { waitUntil: "networkidle" });
await page.getByLabel("De").fill("2026-10-01");
await page.getByLabel("Até").fill(today);
await page.getByTestId("accounting-preview").getByText(/1 fatura\(s\) confirmada\(s\) por exportar/).waitFor({ timeout: 20000 });
check("2a pré-visualização: 1 fatura por exportar", true);
await page.getByRole("button", { name: "Exportar e marcar como enviadas" }).click();
const [download] = await Promise.all([page.waitForEvent("download", { timeout: 30000 }), page.getByRole("button", { name: "Exportar", exact: true }).click()]);
const file = await download.path();
check("2b ficheiro descarregado", download.suggestedFilename() === `contabilidade-2026-10-01-a-${today}.xlsx`, download.suggestedFilename());

const wb = XLSX.read(readFileSync(file));
check("2c folhas Resumo, Faturas, Linhas, Consumos", wb.SheetNames.join() === "Resumo,Faturas,Linhas,Consumos", wb.SheetNames.join());
const fat = XLSX.utils.sheet_to_json(wb.Sheets["Faturas"], { header: 1 });
const row = fat[1];
const col = (name) => row[fat[0].indexOf(name)];
check("2d fatura com fornecedor, NIF e n.º", col("Fornecedor") === "Makro Portugal" && String(col("NIF")) === "500000000" && col("N.º documento") === "FT CONT/1");
check("2e IVA estimado pelas linhas: base 8,00 + IVA 23 % 1,84 = 9,84 (diferença 0)",
  col("Base taxa normal") === 8 && col("IVA taxa normal") === 1.84 && col("Total") === 9.84 && col("Diferença (total − bases − IVA)") === 0, JSON.stringify([col("Base taxa normal"), col("IVA taxa normal"), col("Total")]));
const lin = XLSX.utils.sheet_to_json(wb.Sheets["Linhas"]);
check("2f linha do produto com taxa de IVA", lin.length === 1 && lin[0]["Produto"] === "Lixívia 5 L" && lin[0]["Taxa IVA (%)"] === 23);
const cons = XLSX.utils.sheet_to_json(wb.Sheets["Consumos"]);
const entFat = cons.find((c) => c["Armazém"] === "Limpeza" && c["Tipo"] === "Entradas (faturas)");
check("2g consumos ao custo médio incluem a entrada da fatura (8,00 €)", entFat?.["Valor ao custo médio (€)"] === 8);

// 3) Depois de exportar
await page.getByText("Exportação criada").waitFor({ timeout: 20000 });
check("3a fatura marcada e exportação registada",
  sql(`select count(*) from invoices where id='${invoiceId}' and accounting_export_id is not null`) === "1" && sql("select count(*) from accounting_exports") === "1");
await page.getByTestId("accounting-preview").getByText(/0 fatura\(s\) confirmada\(s\) por exportar/).waitFor({ timeout: 20000 });
check("3b pré-visualização passa a 0 (e 1 já exportada)", await page.getByText(/1 já foram exportadas antes/).isVisible());
const [again] = await Promise.all([page.waitForEvent("download", { timeout: 30000 }), page.getByRole("button", { name: "Descarregar" }).first().click()]);
check("3c o ficheiro volta a ser descarregado do histórico", again.suggestedFilename().endsWith(".xlsx"));

await page.goto(`${BASE}/gestao/faturas`, { waitUntil: "networkidle" });
await page.getByText("Enviada à contabilidade").first().waitFor({ timeout: 20000 });
await page.getByText("FT CONT/1").first().click();
await page.getByText(/Enviada para a contabilidade: já não pode ser anulada/).waitFor({ timeout: 20000 });
check("3d fatura enviada: sem botão Anular", (await page.getByRole("button", { name: "Anular" }).count()) === 0);
check("3e exportação no registo de atividade", sql("select count(*) from access_logs where action='accounting_export'") === "1");
await ctx.close();
await browser.close();
process.exit(finish() ? 1 : 0);
