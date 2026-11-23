// Gera os ficheiros de teste que precisam de bibliotecas (Excel). Corre com: bun e2e/make-fixtures.mjs
import * as XLSX from "xlsx";
import { writeFileSync } from "node:fs";
const ws = XLSX.utils.aoa_to_sheet([
  ["Nome", "Quarto", "Ala"],
  ["Maria Silva", "12", ""], // já existe (seed): ignorada
  ["João Pereira", "7", "Norte"],
  ["joão  pereira", "7", "Norte"], // repetida no ficheiro: ignorada
  ["Ana Costa", "9", "Sul"],
]);
const wb = XLSX.utils.book_new();
XLSX.utils.book_append_sheet(wb, ws, "Utentes");
writeFileSync(
  new URL("./fixtures/utentes.xlsx", import.meta.url).pathname,
  XLSX.write(wb, { type: "buffer", bookType: "xlsx" }),
);
console.log("fixtures/utentes.xlsx");
