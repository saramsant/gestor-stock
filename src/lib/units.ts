/** Unidades usadas em produtos (compra, stock, consumo) — escolhidas de uma lista, não escritas à mão. */
export const UNITS: Array<{ value: string; label: string }> = [
  { value: "unidade", label: "Unidade" },
  { value: "caixa", label: "Caixa" },
  { value: "embalagem", label: "Embalagem" },
  { value: "pacote", label: "Pacote" },
  { value: "pack", label: "Pack" },
  { value: "fardo", label: "Fardo" },
  { value: "saco", label: "Saco" },
  { value: "garrafa", label: "Garrafa" },
  { value: "garrafão", label: "Garrafão" },
  { value: "frasco", label: "Frasco" },
  { value: "lata", label: "Lata" },
  { value: "tubo", label: "Tubo" },
  { value: "rolo", label: "Rolo" },
  { value: "saqueta", label: "Saqueta" },
  { value: "dose", label: "Dose" },
  { value: "palete", label: "Palete" },
  { value: "kg", label: "Quilograma (kg)" },
  { value: "g", label: "Grama (g)" },
  { value: "L", label: "Litro (L)" },
  { value: "ml", label: "Mililitro (ml)" },
  { value: "t", label: "Tonelada (t)" },
];

/** Abreviaturas comuns nas faturas → unidade da lista. */
const SYNONYMS: Record<string, string> = {
  u: "unidade", un: "unidade", und: "unidade", uni: "unidade", unid: "unidade", uds: "unidade", unidades: "unidade",
  pc: "unidade", pcs: "unidade", pec: "unidade", peca: "unidade", pecas: "unidade",
  cx: "caixa", cxs: "caixa", caixas: "caixa",
  emb: "embalagem", embalagens: "embalagem",
  pct: "pacote", pcte: "pacote", pacotes: "pacote",
  pk: "pack", packs: "pack",
  fd: "fardo", fardos: "fardo",
  sc: "saco", sacos: "saco",
  gf: "garrafa", gar: "garrafa", garrafas: "garrafa",
  garrafao: "garrafão", garrafoes: "garrafão",
  frs: "frasco", frascos: "frasco",
  lt: "L", l: "L", litro: "L", litros: "L", lts: "L",
  kgs: "kg", quilo: "kg", quilos: "kg",
  gr: "g", grs: "g", gramas: "g",
  rl: "rolo", rolos: "rolo",
  saq: "saqueta", saquetas: "saqueta",
  to: "t", ton: "t", tons: "t", tonelada: "t", toneladas: "t",
  latas: "lata", tubos: "tubo", doses: "dose", paletes: "palete",
};

const strip = (s: string) =>
  s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();

/**
 * Unidade da lista correspondente a um texto («CX», «un.», «caixa 12 pacotes»), ou null.
 * Usa a primeira palavra.
 */
export function canonicalUnit(raw: string | null | undefined): string | null {
  const word = strip(raw ?? "").split(/[^a-z]+/).find(Boolean);
  if (!word) return null;
  const direct = UNITS.find((u) => strip(u.value) === word);
  if (direct) return direct.value;
  return SYNONYMS[word] ?? null;
}

export function unitLabel(value: string): string {
  return UNITS.find((u) => u.value === value)?.label ?? value;
}
