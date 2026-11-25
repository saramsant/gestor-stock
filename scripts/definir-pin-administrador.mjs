#!/usr/bin/env node
/**
 * Define um PIN aleatório de 6 dígitos para o «Administrador».
 *
 * Correr uma vez logo após criar a base de dados: a migração inicial cria o
 * Administrador com o PIN 1234, e num endereço público quem entrasse primeiro
 * ficaria com a conta. Também serve para recuperar o acesso se o PIN se perder.
 *
 * Também repõe a app autenticadora (Google Authenticator) do Administrador: na
 * primeira ação que pedir confirmação, associa-a de novo com o PIN e o QR.
 *
 * Uso (lê SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY do .env, se existir):
 *   bun run admin:pin
 */
import { randomInt } from "node:crypto";
import { createClient } from "@supabase/supabase-js";

const url = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error("Defina SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY.");
  process.exit(1);
}

const supabase = createClient(url, key, { auth: { persistSession: false } });

const { data: admin, error } = await supabase
  .from("staff")
  .select("id, name, employee_number")
  .eq("id", "00000000-0000-0000-0000-000000000001")
  .maybeSingle();
if (error || !admin) {
  console.error("Administrador não encontrado:", error?.message ?? "sem registo");
  process.exit(1);
}

const { error: totpError } = await supabase.from("staff_totp").delete().eq("staff_id", admin.id);
if (totpError) {
  console.error("Erro ao repor a app autenticadora:", totpError.message);
  console.error("(As migrações estão aplicadas? npx supabase@2 db push) O PIN não foi alterado.");
  process.exit(1);
}

// PIN aleatório que não coincida com o de outra pessoa.
let pin;
for (let i = 0; i < 20; i++) {
  const candidate = String(randomInt(0, 1_000_000)).padStart(6, "0");
  const { data: inUse } = await supabase.rpc("pin_in_use", { _pin: candidate, _exclude_staff: admin.id });
  if (!inUse) {
    pin = candidate;
    break;
  }
}
if (!pin) {
  console.error("Não foi possível gerar um PIN livre.");
  process.exit(1);
}

const { data: hash, error: hashError } = await supabase.rpc("hash_pin", { _pin: pin });
if (hashError || !hash) {
  console.error("Erro ao encriptar o PIN:", hashError?.message);
  process.exit(1);
}

const { error: updError } = await supabase
  .from("staff")
  .update({ pin_hash: hash, must_change_pin: true, active: true })
  .eq("id", admin.id);
if (updError) {
  console.error("Erro ao gravar o PIN:", updError.message);
  process.exit(1);
}

console.log(`Projeto: ${url}`);
console.log(`N.º de funcionário do ${admin.name}: ${admin.employee_number}`);
console.log(`PIN temporário: ${pin}`);
console.log("No primeiro acesso a app pede um PIN novo. Não partilhe este PIN.");
console.log("A app autenticadora associa-se na primeira ação que pedir confirmação (Google Authenticator).");
