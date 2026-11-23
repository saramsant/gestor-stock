// Fase R5 — cabeçalhos de segurança, PIN atual para mudar, telemóvel próprio, registo de atividade,
// importação de utentes (xlsx 0.20.3, sem duplicados), utilizador sem perfis.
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
  typePinPad,
  waLog,
} from "./lib.mjs";

// 1) Cabeçalhos de segurança
{
  const r = await fetch(`${BASE}/login`);
  const csp = r.headers.get("content-security-policy") ?? "";
  check(
    "1a CSP com frame-ancestors 'none' e object-src 'none'",
    csp.includes("frame-ancestors 'none'") && csp.includes("object-src 'none'"),
  );
  check(
    "1b X-Frame-Options, nosniff, Referrer-Policy, Permissions-Policy",
    r.headers.get("x-frame-options") === "DENY" &&
      r.headers.get("x-content-type-options") === "nosniff" &&
      !!r.headers.get("referrer-policy") &&
      (r.headers.get("permissions-policy") ?? "").includes("camera=(self)"),
  );
}

// 2) Mudar o PIN exige o PIN atual
{
  const { ctx, page } = await newPage();
  await login(page, "246802");
  await page.waitForURL(/\/saida/, { timeout: 20000 });
  await page.getByRole("link", { name: "Alterar PIN" }).click();
  await page.waitForURL(/alterar-pin/, { timeout: 20000 });
  check("2a ligação «Alterar PIN» no cabeçalho", true);
  await page.getByText("Introduza o seu PIN atual").waitFor({ timeout: 10000 });
  await typePinPad(page, "000000", "Seguinte");
  await typePinPad(page, "121212", "Seguinte");
  await typePinPad(page, "121212", "Guardar");
  await page
    .getByText(/PIN atual \(ou o código provisório\) está errado/)
    .waitFor({ timeout: 20000 });
  check(
    "2b PIN atual errado: recusado",
    sql("select count(*) from access_logs where action='pin_changed'") === "0",
  );
  await typePinPad(page, "246802", "Seguinte");
  await typePinPad(page, "121212", "Seguinte");
  await typePinPad(page, "121212", "Guardar");
  await page.getByText("PIN alterado com sucesso").waitFor({ timeout: 20000 });
  check(
    "2c com o PIN atual certo: alterado e registado",
    sql("select count(*) from access_logs where action='pin_changed'") === "1",
  );
  await ctx.close();
  const p2 = await newPage();
  await login(p2.page, "121212");
  await p2.page.waitForURL(/\/saida/, { timeout: 20000 });
  check("2d o PIN novo dá acesso", true);
  await p2.ctx.close();
}

// 3) Responsável sem telemóvel regista-o no pedido de código e continua a ação
{
  sql("update staff set phone = null where name = 'Administrador'");
  await mock({ clearWa: true });
  const { ctx, page } = await newPage();
  await login(page, "135790");
  await page.waitForURL(/\/inicio/, { timeout: 20000 });
  await page.goto(`${BASE}/gestao/definicoes`, { waitUntil: "networkidle" });
  await page.getByLabel("Temperatura máxima de transporte — refrigerados (°C)").fill("6");
  await page.getByRole("button", { name: "Guardar limites" }).click();
  await page.getByText(/Não tem telemóvel registado/).waitFor({ timeout: 20000 });
  await page.getByLabel("O meu telemóvel").fill("913 000 222");
  await page.getByLabel("O meu PIN").fill("135790");
  await page.getByRole("button", { name: "Enviar código para este número" }).click();
  await page
    .getByText(/Código enviado para \+351/)
    .first()
    .waitFor({ timeout: 20000 });
  const sent = (await waLog()).at(-1);
  check("3a código enviado para o número novo", sent?.to === "351913000222", sent?.to);
  await page.getByLabel("Código recebido no telemóvel novo").fill(sent.code);
  await page.getByRole("button", { name: "Confirmar telemóvel" }).click();
  // O pedido de código da ação continua, agora para o número registado (2.ª mensagem).
  for (let i = 0; i < 40 && (await waLog()).length < 2; i++) await page.waitForTimeout(500);
  const second = (await waLog()).at(-1);
  check(
    "3b código da ação enviado para o número acabado de registar",
    second?.to === "351913000222" && second?.code !== sent.code,
  );
  await page.getByLabel("Código de confirmação").fill(second.code);
  await page.getByRole("button", { name: "Confirmar", exact: true }).click();
  await page.getByText("Limites HACCP guardados").waitFor({ timeout: 20000 });
  check(
    "3c telemóvel gravado e limites alterados",
    sql("select phone from staff where name='Administrador'") === "+351913000222" &&
      sql("select refrigerated_max_temp from app_settings") === "6.0",
  );

  // 4) Registo de atividade
  await page.goto(`${BASE}/gestao/atividade`, { waitUntil: "networkidle" });
  await page
    .locator("tbody")
    .getByText("Limites HACCP alterados")
    .first()
    .waitFor({ timeout: 20000 });
  const body = await page.locator("tbody").innerText();
  check(
    "4a registo mostra entradas, telemóvel próprio e limites HACCP (de → para)",
    body.includes("Entrada na aplicação") &&
      body.includes("Telemóvel próprio registado") &&
      /refrigerados 5(\.0)?→6(\.0)? °C/.test(body),
  );

  // 5) Importação de utentes (Excel, xlsx 0.20.3): sem duplicados
  await page.goto(`${BASE}/gestao/utentes`, { waitUntil: "networkidle" });
  await page.locator('input[type="file"]').setInputFiles(`${FIXTURES}utentes.xlsx`);
  await page.getByRole("button", { name: "Confirmar importação" }).click();
  await page
    .getByText(/2 utentes importados · 2 já existiam ou estavam repetidos/)
    .waitFor({ timeout: 20000 });
  check(
    "5a Excel lido; 2 novos, 2 ignorados (existente e repetido)",
    sql("select count(*) from residents") === "3",
  );
  await ctx.close();
}

// 6) Funcionário sem perfis
{
  sql(
    `insert into staff (name, pin_hash, must_change_pin) values ('Sem Perfis', extensions.crypt('505050', extensions.gen_salt('bf')), false)`,
  );
  const { ctx, page } = await newPage();
  await login(page, "505050");
  await page.getByText(/Ainda não tem perfis atribuídos/).waitFor({ timeout: 20000 });
  check(
    "6a funcionário sem perfis vê a explicação",
    (await page.getByText("Registo de limpeza").count()) === 0,
  );
  await ctx.close();
}

// 7) Movimentos sem «acima do stock»; estornos assinalados
{
  const { ctx, page } = await newPage();
  await login(page, "135790");
  await page.waitForURL(/\/inicio/, { timeout: 20000 });
  await page.goto(`${BASE}/gestao/movimentos`, { waitUntil: "networkidle" });
  await page.locator("tbody tr").first().waitFor({ timeout: 20000 });
  check(
    "7a ecrã de movimentos sem o filtro «acima do stock»",
    (await page.getByText("Só saídas acima do stock").count()) === 0,
  );
  await ctx.close();
}

await browser.close();
process.exit(finish() ? 1 : 0);
