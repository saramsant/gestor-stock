/**
 * Exportação para a contabilidade: monta as folhas do ficheiro Excel a partir dos dados
 * de uma exportação (faturas enviadas + consumos do período ao custo médio).
 * Função pura (sem rede nem browser), para poder ser testada e reutilizada.
 */
import type { AtQrData } from "@/lib/at-qr";

export type ExportInvoiceItem = {
  description: string;
  quantity: number;
  unit: string;
  unit_price: number | null;
  total_price: number | null;
  product: {
    name: string;
    vat_rate: number;
    warehouse: { name: string } | null;
    category: { name: string } | null;
  } | null;
};

export type ExportInvoice = {
  id: string;
  invoice_number: string | null;
  invoice_date: string | null;
  created_at: string;
  atcud: string | null;
  document_type: string | null;
  total_amount: number | null;
  qr_data: AtQrData | null;
  supplier: { name: string; nif: string | null } | null;
  items: ExportInvoiceItem[];
};

export type ConsumptionRow = {
  warehouse: string;
  category: string;
  kind: string;
  movements: number;
  quantity_value: number;
  without_cost: number;
};

export type ExportData = {
  export: {
    id: string;
    period_from: string;
    period_to: string;
    row_count: number;
    total_amount: number;
    note: string | null;
    created_at: string;
    exported_by: string | null;
  };
  invoices: ExportInvoice[];
  consumption: ConsumptionRow[];
};

export type Sheet = { name: string; rows: (string | number | null)[][] };

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Bases e IVA por escalão: isento, taxa reduzida, intermédia, normal e não sujeito. */
export type VatBreakdown = {
  exempt: number;
  reducedBase: number;
  reducedVat: number;
  intermediateBase: number;
  intermediateVat: number;
  normalBase: number;
  normalVat: number;
  notSubject: number;
  source: "qr" | "linhas";
};

/** Linha: total sem IVA (o da fatura, ou preço × quantidade). */
export const lineTotal = (it: ExportInvoiceItem) =>
  it.total_price != null
    ? Number(it.total_price)
    : it.unit_price != null
      ? round2(Number(it.unit_price) * Number(it.quantity))
      : 0;

/**
 * IVA da fatura: os valores oficiais do QR da AT quando existem; senão, uma estimativa pelas
 * linhas confirmadas e pela taxa de IVA de cada produto (0 → isento; até 6 % → reduzida;
 * até 13 % → intermédia; acima → normal).
 */
export function vatBreakdown(inv: ExportInvoice): VatBreakdown {
  const b: VatBreakdown = {
    exempt: 0,
    reducedBase: 0,
    reducedVat: 0,
    intermediateBase: 0,
    intermediateVat: 0,
    normalBase: 0,
    normalVat: 0,
    notSubject: 0,
    source: "linhas",
  };
  const qr = inv.qr_data;
  if (qr && qr.fiscalSpaces?.length) {
    b.source = "qr";
    for (const s of qr.fiscalSpaces) {
      b.exempt += s.exemptBase;
      b.reducedBase += s.reducedBase;
      b.reducedVat += s.reducedVat;
      b.intermediateBase += s.intermediateBase;
      b.intermediateVat += s.intermediateVat;
      b.normalBase += s.normalBase;
      b.normalVat += s.normalVat;
    }
    b.notSubject = qr.notSubject ?? 0;
  } else {
    for (const it of inv.items) {
      const base = lineTotal(it);
      const rate = Number(it.product?.vat_rate ?? 23);
      const vat = round2((base * rate) / 100);
      if (rate === 0) b.exempt += base;
      else if (rate <= 6) {
        b.reducedBase += base;
        b.reducedVat += vat;
      } else if (rate <= 13) {
        b.intermediateBase += base;
        b.intermediateVat += vat;
      } else {
        b.normalBase += base;
        b.normalVat += vat;
      }
    }
  }
  for (const k of [
    "exempt",
    "reducedBase",
    "reducedVat",
    "intermediateBase",
    "intermediateVat",
    "normalBase",
    "normalVat",
    "notSubject",
  ] as const) {
    b[k] = round2(b[k]);
  }
  return b;
}

export const KIND_LABEL: Record<string, string> = {
  entrada_fatura: "Entradas (faturas)",
  entrada_manual: "Entradas (manuais)",
  saida: "Consumos (saídas)",
  quebra: "Quebras (inventário)",
  sobra: "Sobras (inventário)",
};

const accountingDate = (inv: ExportInvoice) => inv.invoice_date ?? inv.created_at.slice(0, 10);

export function buildAccountingWorkbook(data: ExportData): Sheet[] {
  const e = data.export;
  const invoices = [...data.invoices].sort((a, b) =>
    accountingDate(a).localeCompare(accountingDate(b)),
  );
  const vats = invoices.map((inv) => ({ inv, v: vatBreakdown(inv) }));
  const sum = (f: (x: { inv: ExportInvoice; v: VatBreakdown }) => number) =>
    round2(vats.reduce((s, x) => s + f(x), 0));

  const faturas: Sheet = {
    name: "Faturas",
    rows: [
      [
        "Data",
        "Fornecedor",
        "NIF",
        "N.º documento",
        "ATCUD",
        "Tipo",
        "Base isenta",
        "Base taxa reduzida",
        "IVA taxa reduzida",
        "Base taxa intermédia",
        "IVA taxa intermédia",
        "Base taxa normal",
        "IVA taxa normal",
        "Não sujeito",
        "Total",
        "Diferença (total − bases − IVA)",
        "Origem do IVA",
      ],
      ...vats.map(({ inv, v }) => {
        const bases = v.exempt + v.reducedBase + v.intermediateBase + v.normalBase + v.notSubject;
        const iva = v.reducedVat + v.intermediateVat + v.normalVat;
        const total = inv.total_amount == null ? null : Number(inv.total_amount);
        return [
          accountingDate(inv),
          inv.supplier?.name ?? "",
          inv.supplier?.nif ?? inv.qr_data?.issuerNif ?? "",
          inv.invoice_number ?? "",
          inv.atcud ?? "",
          inv.document_type ?? "",
          v.exempt,
          v.reducedBase,
          v.reducedVat,
          v.intermediateBase,
          v.intermediateVat,
          v.normalBase,
          v.normalVat,
          v.notSubject,
          total,
          total == null ? null : round2(total - bases - iva),
          v.source === "qr"
            ? "QR da AT (oficial)"
            : "Estimado pelas linhas (taxa de IVA dos produtos)",
        ];
      }),
      [
        "TOTAL",
        "",
        "",
        "",
        "",
        "",
        sum((x) => x.v.exempt),
        sum((x) => x.v.reducedBase),
        sum((x) => x.v.reducedVat),
        sum((x) => x.v.intermediateBase),
        sum((x) => x.v.intermediateVat),
        sum((x) => x.v.normalBase),
        sum((x) => x.v.normalVat),
        sum((x) => x.v.notSubject),
        sum((x) => Number(x.inv.total_amount ?? 0)),
        null,
        "",
      ],
    ],
  };

  const linhas: Sheet = {
    name: "Linhas",
    rows: [
      [
        "Data",
        "Fornecedor",
        "N.º documento",
        "Produto",
        "Descrição na fatura",
        "Armazém",
        "Categoria",
        "Quantidade",
        "Unidade",
        "Preço unit. s/ IVA",
        "Total s/ IVA",
        "Taxa IVA (%)",
      ],
      ...invoices.flatMap((inv) =>
        inv.items.map((it) => [
          accountingDate(inv),
          inv.supplier?.name ?? "",
          inv.invoice_number ?? "",
          it.product?.name ?? "",
          it.description,
          it.product?.warehouse?.name ?? "",
          it.product?.category?.name ?? "",
          Number(it.quantity),
          it.unit,
          it.unit_price == null ? null : Number(it.unit_price),
          lineTotal(it),
          it.product ? Number(it.product.vat_rate) : null,
        ]),
      ),
    ],
  };

  const consumos: Sheet = {
    name: "Consumos",
    rows: [
      [
        "Armazém",
        "Categoria",
        "Tipo",
        "Valor ao custo médio (€)",
        "N.º de movimentos",
        "Movimentos sem custo conhecido",
      ],
      ...data.consumption.map((c) => [
        c.warehouse,
        c.category,
        KIND_LABEL[c.kind] ?? c.kind,
        Number(c.quantity_value),
        Number(c.movements),
        Number(c.without_cost),
      ]),
    ],
  };

  // Resumo: consumo (saídas + quebras − sobras) por armazém
  const byWarehouse = new Map<string, number>();
  for (const c of data.consumption) {
    const sign = c.kind === "saida" || c.kind === "quebra" ? 1 : c.kind === "sobra" ? -1 : 0;
    if (sign)
      byWarehouse.set(
        c.warehouse,
        round2((byWarehouse.get(c.warehouse) ?? 0) + sign * Number(c.quantity_value)),
      );
  }
  const withoutCost = data.consumption.reduce((s, c) => s + Number(c.without_cost), 0);
  const resumo: Sheet = {
    name: "Resumo",
    rows: [
      ["Exportação para a contabilidade"],
      ["Período", `${e.period_from} a ${e.period_to}`],
      ["Exportado em", e.created_at.slice(0, 16).replace("T", " ")],
      ["Exportado por", e.exported_by ?? ""],
      ...(e.note ? [["Nota", e.note]] : []),
      [],
      ["Faturas de compra", invoices.length],
      ["Total das faturas (com IVA)", sum((x) => Number(x.inv.total_amount ?? 0))],
      [
        "Total das bases (sem IVA)",
        sum(
          (x) =>
            x.v.exempt + x.v.reducedBase + x.v.intermediateBase + x.v.normalBase + x.v.notSubject,
        ),
      ],
      ["Total do IVA", sum((x) => x.v.reducedVat + x.v.intermediateVat + x.v.normalVat)],
      ["Faturas com IVA estimado (sem QR)", vats.filter((x) => x.v.source === "linhas").length],
      [],
      ["Consumo do período ao custo médio (saídas + quebras − sobras)"],
      ...[...byWarehouse.entries()].map(([w, v]) => [w, v]),
      ["Total", round2([...byWarehouse.values()].reduce((s, v) => s + v, 0))],
      ...(withoutCost
        ? [
            [],
            [
              `Atenção: ${withoutCost} movimento(s) sem custo conhecido (entradas sem preço) não estão valorizados.`,
            ],
          ]
        : []),
    ],
  };

  return [resumo, faturas, linhas, consumos];
}

/** Nome do ficheiro: contabilidade-AAAA-MM-DD-a-AAAA-MM-DD.xlsx */
export const exportFileName = (e: { period_from: string; period_to: string }) =>
  `contabilidade-${e.period_from}-a-${e.period_to}.xlsx`;
