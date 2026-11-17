/**
 * Código QR da AT (Portaria n.º 195/2020) presente nas faturas certificadas.
 * Formato: campos «código:valor» separados por «*», começando por «A:».
 *
 *  A NIF do emitente · B NIF do adquirente · C país do adquirente · D tipo de documento
 *  E estado do documento · F data (AAAAMMDD) · G identificação do documento · H ATCUD
 *  I1–I8 / J1–J8 / K1–K8 espaço fiscal e bases/IVA por taxa (isenta, reduzida, intermédia, normal)
 *  L não sujeito / não tributável · M imposto do selo · N total de impostos
 *  O total do documento com impostos · P retenção na fonte · Q hash (4 car.) · R n.º do certificado
 *
 * Confirmar sempre com as especificações técnicas publicadas no Portal das Finanças.
 */
import { isValidNif, normalizeNif } from "@/lib/nif";

export type FiscalSpace = {
  space: string;
  exemptBase: number;
  reducedBase: number;
  reducedVat: number;
  intermediateBase: number;
  intermediateVat: number;
  normalBase: number;
  normalVat: number;
};

export type AtQrData = {
  issuerNif: string;
  buyerNif: string | null;
  buyerCountry: string | null;
  documentType: string | null;
  documentStatus: string | null;
  date: string | null;
  number: string | null;
  atcud: string | null;
  fiscalSpaces: FiscalSpace[];
  notSubject: number;
  stampDuty: number;
  totalTaxes: number | null;
  total: number | null;
  withholding: number;
  certificate: string | null;
};

const num = (v: string | undefined) => {
  if (v == null || v.trim() === "") return null;
  const n = Number(v.trim().replace(",", "."));
  return Number.isFinite(n) ? n : null;
};

/** Interpreta o texto do QR. Devolve null se não for um QR da AT. */
export function parseAtQr(raw: string): AtQrData | null {
  const text = raw.trim();
  if (!/^A:/.test(text)) return null;
  const f: Record<string, string> = {};
  for (const part of text.split("*")) {
    const i = part.indexOf(":");
    if (i > 0) f[part.slice(0, i).trim().toUpperCase()] = part.slice(i + 1).trim();
  }
  if (!f["A"]) return null;

  const fiscalSpaces: FiscalSpace[] = [];
  for (const p of ["I", "J", "K"]) {
    const space = f[`${p}1`];
    if (!space || space === "0") continue;
    fiscalSpaces.push({
      space,
      exemptBase: num(f[`${p}2`]) ?? 0,
      reducedBase: num(f[`${p}3`]) ?? 0,
      reducedVat: num(f[`${p}4`]) ?? 0,
      intermediateBase: num(f[`${p}5`]) ?? 0,
      intermediateVat: num(f[`${p}6`]) ?? 0,
      normalBase: num(f[`${p}7`]) ?? 0,
      normalVat: num(f[`${p}8`]) ?? 0,
    });
  }

  const d = f["F"] ?? "";
  return {
    issuerNif: normalizeNif(f["A"]),
    buyerNif: f["B"] ? normalizeNif(f["B"]) : null,
    buyerCountry: f["C"] || null,
    documentType: f["D"] || null,
    documentStatus: f["E"] || null,
    date: /^\d{8}$/.test(d) ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}` : null,
    number: f["G"] || null,
    atcud: f["H"] || null,
    fiscalSpaces,
    notSubject: num(f["L"]) ?? 0,
    stampDuty: num(f["M"]) ?? 0,
    totalTaxes: num(f["N"]),
    total: num(f["O"]),
    withholding: num(f["P"]) ?? 0,
    certificate: f["R"] || null,
  };
}

/** Soma das bases tributáveis (sem IVA), incluindo isentas e não sujeitas. */
export function taxableBase(q: AtQrData): number {
  return round2(
    q.fiscalSpaces.reduce((s, x) => s + x.exemptBase + x.reducedBase + x.intermediateBase + x.normalBase, 0) + q.notSubject,
  );
}

/** Documentos que podem dar entrada de stock. */
export const STOCK_DOCUMENT_TYPES = ["FT", "FS", "FR", "VD", "GR", "GT", "GA"];
/** Documentos que nunca dão entrada (notas de crédito/débito). */
export const BLOCKED_DOCUMENT_TYPES = ["NC", "ND"];

const DOC_LABELS: Record<string, string> = {
  FT: "Fatura",
  FS: "Fatura simplificada",
  FR: "Fatura-recibo",
  NC: "Nota de crédito",
  ND: "Nota de débito",
  GR: "Guia de remessa",
  GT: "Guia de transporte",
  GA: "Guia de movimentação de ativos",
  VD: "Venda a dinheiro",
};
export const documentLabel = (t: string | null) => (t ? (DOC_LABELS[t] ?? t) : "Documento");

// Taxas de IVA por espaço fiscal (confirmar com o Orçamento do Estado em vigor).
const VAT_RATES: Record<string, { reduced: number[]; intermediate: number[]; normal: number[] }> = {
  PT: { reduced: [6], intermediate: [13], normal: [23] },
  "PT-AC": { reduced: [4], intermediate: [9], normal: [16] },
  "PT-MA": { reduced: [4, 5], intermediate: [12], normal: [22] },
};

const TOLERANCE = 0.05;
const round2 = (n: number) => Math.round(n * 100) / 100;
const fmt = (n: number) => n.toFixed(2).replace(".", ",");

export type QrCheck = { errors: string[]; warnings: string[] };

/**
 * Validações determinísticas do QR. Um erro impede a confirmação; um aviso
 * deve ser mostrado ao utilizador.
 */
export function validateAtQr(q: AtQrData): QrCheck {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!isValidNif(q.issuerNif)) errors.push(`NIF do emitente (${q.issuerNif}) inválido.`);
  if (!q.number) errors.push("O QR não tem a identificação do documento (n.º).");
  if (!q.date) errors.push("O QR não tem a data do documento.");
  if (q.total == null) errors.push("O QR não tem o total do documento.");
  if (q.documentStatus === "A") errors.push("O documento está anulado pelo emitente.");
  if (q.documentType && BLOCKED_DOCUMENT_TYPES.includes(q.documentType)) {
    errors.push(`${documentLabel(q.documentType)}: não dá entrada de stock.`);
  } else if (q.documentType && !STOCK_DOCUMENT_TYPES.includes(q.documentType)) {
    warnings.push(`Tipo de documento pouco habitual para compras: ${documentLabel(q.documentType)}.`);
  }

  if (q.total != null && q.totalTaxes != null) {
    const expected = taxableBase(q) + q.totalTaxes;
    if (Math.abs(expected - q.total) > TOLERANCE) {
      warnings.push(`Bases + impostos (${fmt(expected)} €) não batem com o total do QR (${fmt(q.total)} €).`);
    }
  }

  for (const s of q.fiscalSpaces) {
    const rates = VAT_RATES[s.space];
    if (!rates) continue;
    for (const [base, vat, list, label] of [
      [s.reducedBase, s.reducedVat, rates.reduced, "reduzida"],
      [s.intermediateBase, s.intermediateVat, rates.intermediate, "intermédia"],
      [s.normalBase, s.normalVat, rates.normal, "normal"],
    ] as const) {
      if (base <= 0) continue;
      const ok = list.some((r) => Math.abs((base * r) / 100 - vat) <= Math.max(TOLERANCE, base * 0.001));
      if (!ok) warnings.push(`IVA à taxa ${label} (${s.space}) não corresponde a ${list.join(" ou ")}%: base ${fmt(base)} €, IVA ${fmt(vat)} €.`);
    }
  }
  return { errors, warnings };
}

/** Avisos que comparam o QR com as linhas e com o que a IA leu. */
export function crossCheck(
  q: AtQrData,
  lines: Array<{ total: number | null }>,
  aiTotal: number | null | undefined,
): string[] {
  const out: string[] = [];
  const totals = lines.map((l) => l.total);
  if (totals.length && totals.every((t) => t != null)) {
    const sum = round2(totals.reduce<number>((s, t) => s + (t ?? 0), 0));
    const base = taxableBase(q);
    if (base > 0 && Math.abs(sum - base) > TOLERANCE) {
      out.push(`A soma das linhas (${fmt(sum)} €) não bate com o total sem IVA do QR (${fmt(base)} €). Pode haver descontos ou linhas em falta.`);
    }
  }
  if (aiTotal != null && q.total != null && Math.abs(aiTotal - q.total) > TOLERANCE) {
    out.push(`O Claude leu um total de ${fmt(aiTotal)} €; foi usado o do QR (${fmt(q.total)} €).`);
  }
  return out;
}
