// Fase R2 — leitura por papel (API real), temperaturas só pela cozinha, limites do login, aviso no Painel, limite do Claude.
import {
  BASE,
  FIXTURES,
  browser,
  check,
  claudeLog,
  finish,
  login,
  mock,
  newPage,
  rest,
  sql,
} from "./lib.mjs";

{
  const { ctx, page } = await newPage();
  sql(
    `insert into invoices (file_name, created_by_staff_id) values ('r2.pdf', '00000000-0000-0000-0000-000000000001')`,
  );
  await login(page, "246802");
  await page.waitForURL(/\/saida/, { timeout: 20000 });
  await page.getByText("Maria Silva").waitFor({ timeout: 20000 });
  check("1a auxiliar vê os utentes (saída para utente)", true);
  const inv = await rest(page, "invoices?select=id");
  check(
    "1b auxiliar: API devolve 0 faturas",
    inv.status === 200 && inv.body.length === 0,
    `status ${inv.status}`,
  );
  const eq = await rest(page, "equipment?select=id");
  check("1c auxiliar: API devolve 0 equipamentos", eq.status === 200 && eq.body.length === 0);
  const stf = await rest(page, "staff?select=pin_hash");
  check(
    "1d auxiliar: pin_hash recusado pela API",
    stf.status === 401 || stf.status === 403,
    `status ${stf.status}`,
  );
  await page.goto(`${BASE}/temperaturas`);
  await page.waitForURL(/\/(inicio|saida)/, { timeout: 20000 });
  check("1e auxiliar: /temperaturas redireciona", true);
  await ctx.close();
}
{
  const { ctx, page } = await newPage();
  await login(page, "369258");
  await page.waitForURL(/\/cozinha/, { timeout: 20000 });
  await page.goto(`${BASE}/temperaturas`, { waitUntil: "networkidle" });
  await page.getByText("Frigorífico cozinha").click();
  await page.getByRole("button", { name: "Guardar temperatura" }).click();
  await page.waitForTimeout(1500);
  check(
    "2a cozinha regista temperatura",
    sql(
      "select count(*) from equipment_temperatures where staff_id='00000000-0000-0000-0000-000000000003'",
    ) === "1",
  );
  const res = await rest(page, "residents?select=id");
  check("2b cozinha: API devolve 0 utentes", res.status === 200 && res.body.length === 0);
  await ctx.close();
}
{
  const { ctx, page } = await newPage();
  sql("delete from login_attempts");
  await login(page, "000001");
  await page.getByText("Número de funcionário ou código incorreto.").waitFor({ timeout: 20000 });
  const ip = sql("select ip from login_attempts order by created_at desc limit 1");
  check("3a tentativa errada registada", !!ip, `ip ${ip}`);
  sql(`insert into login_attempts (ip, success) select '${ip}', false from generate_series(1, 5)`);
  const t0 = Date.now();
  await login(page, "246802");
  await page.waitForURL(/\/saida/, { timeout: 30000 });
  check(
    "3b com 6 falhas, o PIN certo entra mas depois de esperar",
    Date.now() - t0 >= 2000,
    `${Date.now() - t0} ms`,
  );
  await page.getByRole("button", { name: "Sair" }).click();
  await page.waitForURL(/\/login/);
  sql(`insert into login_attempts (ip, success) select '${ip}', false from generate_series(1, 14)`);
  await login(page, "246802");
  await page.getByText(/a partir desta rede/).waitFor({ timeout: 20000 });
  check("3c às 20 falhas, a rede fica bloqueada (mesmo com o PIN certo)", true);
  sql("delete from login_attempts");
  sql(
    "insert into login_attempts (ip, success, device_id) select '10.0.' || (g % 50) || '.1', false, 'd' || g from generate_series(1, 80) g",
  );
  await login(page, "135790");
  await page.waitForURL(/\/inicio/, { timeout: 30000 });
  check("3d 80 falhas de outras redes não impedem a entrada (sem bloqueio global)", true);
  await page.goto(`${BASE}/gestao`, { waitUntil: "networkidle" });
  await page.getByText("Muitas tentativas de PIN erradas").waitFor({ timeout: 20000 });
  const txt = await page.getByRole("alert").filter({ hasText: "Muitas tentativas" }).innerText();
  check(
    "4a Painel avisa o responsável",
    /80 na última hora, de 50 redes/.test(txt),
    txt.slice(0, 80),
  );
  await ctx.close();
}
{
  sql("delete from login_attempts");
  await mock({ clearLog: true, reply: {} });
  const { ctx, page } = await newPage();
  await login(page, "135790");
  await page.waitForURL(/\/inicio/, { timeout: 30000 });
  await page.goto(`${BASE}/gestao/faturas`, { waitUntil: "networkidle" });
  await page.getByLabel("PDF ou imagem da fatura").setInputFiles(`${FIXTURES}fatura-sem-qr.pdf`);
  await page.getByText("Detalhe da fatura").waitFor({ timeout: 60000 });
  await page.waitForTimeout(1500);
  const reler = page.getByRole("button", { name: "Reler linhas (Claude)" });
  for (let i = 0; i < 2; i++) {
    await reler.click();
    await page.waitForTimeout(500);
    await page.waitForFunction(
      () =>
        ![...document.querySelectorAll("button")].some(
          (b) => b.textContent?.includes("Reler linhas") && b.disabled,
        ),
      null,
      { timeout: 30000 },
    );
  }
  const before = (await claudeLog()).length;
  await reler.click();
  await page.getByText(/já foi lida 3 vezes pelo Claude/).waitFor({ timeout: 20000 });
  const after = (await claudeLog()).length;
  check(
    "5a 4.ª leitura da mesma fatura recusada, sem chamar o Claude",
    after === before,
    `chamadas ${before} → ${after}`,
  );
  check("5b foram feitas exatamente 3 leituras", after === 3, `${after}`);
  await ctx.close();
}
await browser.close();
process.exit(finish() ? 1 : 0);
