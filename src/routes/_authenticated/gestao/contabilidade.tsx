import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { Download, FileText, ShoppingBasket, Trophy } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { EmptyState, NativeSelect, PageHeader, TextField } from "@/components/app/form";
import { formatQty } from "@/components/app/exit-ui";
import { downloadCsv, formatDate, formatMoney } from "@/lib/format";
import { productsQuery, suppliersQuery, warehousesQuery } from "@/lib/queries";
import {
  getInvoiceDownloadUrl,
  getPurchaseHistory,
  type PurchaseLine,
} from "@/lib/purchases.functions";

export const Route = createFileRoute("/_authenticated/gestao/contabilidade")({
  head: () => ({ meta: [{ title: "Histórico de compras — Gestão de Stocks" }] }),
  component: PurchasesPage,
});

const CSV_HEADERS = [
  "Data",
  "Documento",
  "Fornecedor",
  "Produto",
  "Armazém",
  "Quantidade",
  "Unidade",
  "Preço unitário (€)",
  "Total (€)",
];

const round2 = (n: number) => Math.round(n * 100) / 100;

type ProductSummary = {
  productId: string;
  product: string;
  purchases: number;
  totalQty: number;
  unit: string;
  lastPrice: number | null;
  minPrice: number | null;
  avgPrice: number | null;
  bestSupplier: string | null;
};

function summarize(lines: PurchaseLine[]): ProductSummary[] {
  const byProduct = new Map<string, PurchaseLine[]>();
  for (const l of lines) {
    const arr = byProduct.get(l.productId) ?? [];
    arr.push(l);
    byProduct.set(l.productId, arr);
  }
  return [...byProduct.entries()]
    .map(([productId, ls]) => {
      const priced = ls.filter((l) => l.unitPrice != null);
      // B22: média ponderada pela quantidade comprada.
      const pricedQty = priced.reduce((s, l) => s + l.quantity, 0);
      const avg = priced.length
        ? round2(
            pricedQty > 0
              ? priced.reduce((s, l) => s + (l.unitPrice ?? 0) * l.quantity, 0) / pricedQty
              : priced.reduce((s, l) => s + (l.unitPrice ?? 0), 0) / priced.length,
          )
        : null;
      // Melhor fornecedor: menor preço médio por unidade
      const bySupplier = new Map<string, { name: string; sum: number; n: number }>();
      for (const l of priced) {
        const key = l.supplierId ?? l.supplier ?? "?";
        const cur = bySupplier.get(key) ?? { name: l.supplier || "Sem fornecedor", sum: 0, n: 0 };
        // Ponderado pela quantidade (B22).
        cur.sum += (l.unitPrice ?? 0) * l.quantity;
        cur.n += l.quantity;
        bySupplier.set(key, cur);
      }
      let bestSupplier: string | null = null;
      let bestAvg = Infinity;
      for (const s of bySupplier.values()) {
        const a = s.sum / s.n;
        if (a < bestAvg) {
          bestAvg = a;
          bestSupplier = s.name;
        }
      }
      // ls vem ordenado por data desc — a primeira linha com preço é a mais recente
      const last = priced[0]?.unitPrice ?? null;
      return {
        productId,
        product: ls[0]?.product ?? "",
        purchases: ls.length,
        totalQty: round2(ls.reduce((s, l) => s + l.quantity, 0)),
        unit: ls[0]?.unit ?? "",
        lastPrice: last,
        minPrice: priced.length ? Math.min(...priced.map((l) => l.unitPrice ?? 0)) : null,
        avgPrice: avg,
        bestSupplier: bySupplier.size > 1 ? bestSupplier : null,
      } satisfies ProductSummary;
    })
    .sort((a, b) => a.product.localeCompare(b.product));
}

function PurchasesPage() {
  const [f, setF] = useState({ productId: "", supplierId: "", warehouseId: "", from: "", to: "" });
  const fetchHistory = useServerFn(getPurchaseHistory);
  const fetchPdf = useServerFn(getInvoiceDownloadUrl);

  const history = useQuery({
    queryKey: ["purchases", f.productId, f.supplierId, f.warehouseId, f.from, f.to],
    queryFn: () =>
      fetchHistory({
        data: {
          ...(f.productId ? { productId: f.productId } : {}),
          ...(f.supplierId ? { supplierId: f.supplierId } : {}),
          ...(f.warehouseId ? { warehouseId: f.warehouseId } : {}),
          ...(f.from ? { from: f.from } : {}),
          ...(f.to ? { to: f.to } : {}),
        },
      }),
  });
  const products = useQuery(productsQuery({ includeInactive: true }));
  const suppliers = useQuery(suppliersQuery);
  const warehouses = useQuery(warehousesQuery);

  const lines = history.data ?? [];
  const summaries = summarize(lines);
  const withPrice = lines.filter((l) => l.unitPrice != null).length;
  const totalSpent = round2(lines.reduce((s, l) => s + (l.total ?? 0), 0));

  const openPdf = async (invoiceId: string) => {
    try {
      const url = await fetchPdf({ data: { invoiceId } });
      window.open(url, "_blank");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Erro ao abrir a fatura");
    }
  };

  const exportCsv = () =>
    downloadCsv(
      `historico-compras-${new Date().toISOString().slice(0, 10)}.csv`,
      CSV_HEADERS,
      lines.map((l) => [
        formatDate(l.date),
        l.invoiceNumber ?? "Entrada direta",
        l.supplier,
        l.product,
        l.warehouse,
        l.quantity,
        l.unit,
        l.unitPrice ?? "",
        l.total ?? "",
      ]),
    );

  return (
    <div className="space-y-6">
      <PageHeader
        title="Histórico de compras"
        description="Consulte preços por artigo, compare fornecedores e veja as quantidades compradas. Abra a fotografia de cada fatura para enviar à contabilidade."
      />

      <section className="space-y-4 rounded-2xl border bg-card p-4 shadow-sm">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <NativeSelect
            label="Produto"
            value={f.productId}
            onChange={(v) => setF({ ...f, productId: v })}
            placeholder="Todos"
            options={(products.data ?? []).map((p) => ({ value: p.id, label: p.name }))}
          />
          <NativeSelect
            label="Fornecedor"
            value={f.supplierId}
            onChange={(v) => setF({ ...f, supplierId: v })}
            placeholder="Todos"
            options={(suppliers.data ?? []).map((s) => ({ value: s.id, label: s.name }))}
          />
          <NativeSelect
            label="Armazém"
            value={f.warehouseId}
            onChange={(v) => setF({ ...f, warehouseId: v })}
            placeholder="Todos"
            options={(warehouses.data ?? []).map((w) => ({ value: w.id, label: w.name }))}
          />
          <TextField
            label="De"
            type="date"
            value={f.from}
            onChange={(v) => setF({ ...f, from: v })}
          />
          <TextField label="Até" type="date" value={f.to} onChange={(v) => setF({ ...f, to: v })} />
        </div>

        {history.isLoading ? <p className="text-muted-foreground">A carregar…</p> : null}

        {!history.isLoading && lines.length === 0 ? (
          <EmptyState>Sem compras registadas com estes filtros.</EmptyState>
        ) : null}

        {lines.length > 0 ? (
          <>
            <div className="grid gap-3 sm:grid-cols-3">
              <Stat label="Compras" value={String(lines.length)} />
              <Stat label="Com preço registado" value={`${withPrice} de ${lines.length}`} />
              <Stat label="Total gasto (s/ IVA)" value={formatMoney(totalSpent)} />
            </div>

            <section className="space-y-2">
              <h2 className="flex items-center gap-2 text-lg font-bold">
                <Trophy className="size-5 text-primary" /> Resumo por artigo
              </h2>
              <div className="overflow-x-auto rounded-xl border">
                <table className="w-full text-sm">
                  <thead className="bg-secondary/60 text-left text-xs uppercase tracking-wide text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2">Artigo</th>
                      <th className="px-3 py-2 text-right">Compras</th>
                      <th className="px-3 py-2 text-right">Quantidade</th>
                      <th className="px-3 py-2 text-right">Último preço</th>
                      <th className="px-3 py-2 text-right">Mínimo</th>
                      <th className="px-3 py-2 text-right">Média</th>
                      <th className="px-3 py-2">Melhor fornecedor</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {summaries.map((s) => (
                      <tr key={s.productId}>
                        <td className="px-3 py-2 font-medium">{s.product}</td>
                        <td className="px-3 py-2 text-right">{s.purchases}</td>
                        <td className="px-3 py-2 text-right whitespace-nowrap">
                          {formatQty(s.totalQty)} {s.unit}
                        </td>
                        <td className="px-3 py-2 text-right">
                          {s.lastPrice != null ? formatMoney(s.lastPrice) : "—"}
                        </td>
                        <td className="px-3 py-2 text-right">
                          {s.minPrice != null ? formatMoney(s.minPrice) : "—"}
                        </td>
                        <td className="px-3 py-2 text-right">
                          {s.avgPrice != null ? formatMoney(s.avgPrice) : "—"}
                        </td>
                        <td className="px-3 py-2">{s.bestSupplier ?? "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            <section className="space-y-2">
              <h2 className="flex items-center gap-2 text-lg font-bold">
                <ShoppingBasket className="size-5 text-primary" /> Compras
                <span className="text-sm font-normal text-muted-foreground">({lines.length})</span>
              </h2>
              <div className="overflow-x-auto rounded-xl border">
                <table className="w-full text-sm">
                  <thead className="bg-secondary/60 text-left text-xs uppercase tracking-wide text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2">Data</th>
                      <th className="px-3 py-2">Documento</th>
                      <th className="px-3 py-2">Fornecedor</th>
                      <th className="px-3 py-2">Produto</th>
                      <th className="px-3 py-2 text-right">Qtd</th>
                      <th className="px-3 py-2 text-right">Preço unit.</th>
                      <th className="px-3 py-2 text-right">Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {lines.map((l) => (
                      <tr key={l.movementId}>
                        <td className="px-3 py-2 whitespace-nowrap">{formatDate(l.date)}</td>
                        <td className="px-3 py-2">
                          {l.invoiceId ? (
                            <Button
                              variant="outline"
                              size="sm"
                              className="h-9 gap-1"
                              onClick={() => openPdf(l.invoiceId!)}
                            >
                              <FileText className="size-4" /> {l.invoiceNumber || "Fatura"}
                            </Button>
                          ) : (
                            <span className="text-muted-foreground">Entrada direta</span>
                          )}
                        </td>
                        <td className="px-3 py-2">{l.supplier || "—"}</td>
                        <td className="px-3 py-2">{l.product}</td>
                        <td className="px-3 py-2 text-right whitespace-nowrap">
                          {formatQty(l.quantity)} {l.unit}
                        </td>
                        <td className="px-3 py-2 text-right">
                          {l.unitPrice != null ? formatMoney(l.unitPrice) : "—"}
                        </td>
                        <td className="px-3 py-2 text-right font-semibold">
                          {l.total != null ? formatMoney(l.total) : "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="flex justify-end">
                <Button variant="outline" className="h-12 gap-2" onClick={exportCsv}>
                  <Download className="size-5" /> Exportar CSV
                </Button>
              </div>
            </section>
          </>
        ) : null}
      </section>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border bg-background p-3">
      <p className="text-xs uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className="text-xl font-bold">{value}</p>
    </div>
  );
}
