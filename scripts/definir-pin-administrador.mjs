#!/usr/bin/env node
/**
 * Define um PIN aleatório de 6 dígitos para o «Administrador».
 *
 * Correr uma vez logo após criar a base de dados: a migração inicial cria o
 * Administrador com o PIN 1234, e num endereço público quem entrasse primeiro
 * ficaria com a conta. Também serve para recuperar o acesso se o PIN se perder.
 *
 * Opcional: ADMIN_PHONE=912345678 regista o telemóvel (WhatsApp) do Administrador,
 * necessário para receber os códigos de confirmação das ações sensíveis.
 *
 * Uso:
 *   SUPABASE_URL=https://<projeto>.supabase.co SUPABASE_SERVICE_ROLE_KEY=<chave secreta> \
 *     [ADMIN_PHONE=912345678] node scripts/definir-pin-administrador.mjs
 */
import { randomInt } from "node:crypto";
import { createClient } from "@supabase/supabase-js";

const url = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error("Defina SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY.");
  process.exit(1);
}

let phone = null;
if (process.env.ADMIN_PHONE) {
  let v = process.env.ADMIN_PHONE.replace(/[\s().-]/g, "");
  if (v.startsWith("00")) v = "+" + v.slice(2);
  if (/^9\d{8}$/.test(v)) v = "+351" + v;
  if (!/^\+[1-9]\d{7,14}$/.test(v)) {
    console.error("ADMIN_PHONE inválido (ex.: 912345678 ou +351912345678).");
    process.exit(1);
  }
  phone = v;
}

const supabase = createClient(url, key, { auth: { persistSession: false } });

const { data: admin, error } = await supabase
  .from("staff")
  .select("id, name")
  .eq("id", "00000000-0000-0000-0000-000000000001")
  .maybeSingle();
if (error || !admin) {
  console.error("Administrador não encontrado:", error?.message ?? "sem registo");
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
  .update({ pin_hash: hash, must_change_pin: true, active: true, ...(phone ? { phone } : {}) })
  .eq("id", admin.id);
if (updError) {
  console.error("Erro ao gravar o PIN:", updError.message);
  process.exit(1);
}

console.log(`PIN temporário do ${admin.name}: ${pin}`);
if (phone) console.log(`Telemóvel (WhatsApp) registado: ${phone}`);
console.log("No primeiro acesso a app pede um PIN novo. Não partilhe este PIN.");
