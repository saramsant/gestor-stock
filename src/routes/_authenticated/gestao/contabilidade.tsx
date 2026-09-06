import { createFileRoute } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { Calculator, Download, Send } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { EmptyState, PageHeader, TextField } from "@/components/app/form";
import { formatQty } from "@/components/app/exit-ui";
import { downloadCsv, formatDate, formatDateTime, formatMoney } from "@/lib/format";
import { accountingExportsQuery, daysAgoIso } from "@/lib/queries";
import { createAccountingExport, getAccountingExportLines, getPendingAccounting, type AccountingLine } from "@/lib/accounting.functions";

export const Route = createFileRoute("/_authenticated/gestao/contabilidade")({
  head: () => ({ meta: [{ title: "Contabilidade — Gestão de Stocks" }] }),
  component: AccountingPage,
});

const CSV_HEADERS = [
  "Data",
  "Tipo documento",
  "Nº documento",
  "Fornecedor",
  "NIF",
  "Produto",
  "Armazém",
  "Quantidade",
  "Unidade",
  "Preço unitário (€)",
  "Valor s/ IVA (€)",
  "Taxa IVA (%)",
  "IVA estimado (€)",
  "Total c/ IVA (€)",
];

function linesToCsv(lines: AccountingLine[]) {
  return lines.map((l) => [
    formatDate(l.date),
    l.documentType,
    l.documentNumber,
    l.supplier,
    l.nif,
    l.product,
    l.warehouse,
    l.quantity,
    l.unit,
    l.unitPrice ?? "",
    l.net,
    l.vatRate,
    l.vat,
    l.gross,
  ]);
}

const stamp = () => new Date().toISOString().slice(0, 10);

function AccountingPage() {
  const qc = useQueryClient();
  const [f, setF] = useState({ from: daysAgoIso(30).slice(0, 10), to: "", note: "" });
  const [busy, setBusy] = useState(false);

  const fetchPending = useServerFn(getPendingAccounting);
  const doExport = useServerFn(createAccountingExport);
  const fetchExportLines = useServerFn(getAccountingExportLines);

  const pending = useQuery({
    queryKey: ["accounting", "pending", f.from, f.to],
    queryFn: () => fetchPending({ data: { ...(f.from ? { from: f.from } : {}), ...(f.to ? { to: f.to } : {}) } }),
  });
  const exportsList = useQuery(accountingExportsQuery);

  const lines = pending.data ?? [];
  const totals = lines.reduce(
    (acc, l) => ({ net: acc.net + l.net, vat: acc.vat + l.vat, gross: acc.gross + l.gross }),
    { net: 0, vat: 0, gross: 0 },
  );
  const withoutPrice = lines.filter((l) => l.unitPrice == null).length;

  const previewCsv = () => downloadCsv(`contabilidade-previsualizacao-${stamp()}.csv`, CSV_HEADERS, linesToCsv(lines));

  const exportAndMark = async () => {
    if (!confirm(`Enviar ${lines.length} linha(s) para a contabilidade? Depois de enviadas, as faturas e movimentos ficam bloqueados.`)) return;
    setBusy(true);
    try {
      const res = await doExport({ data: { ...(f.from ? { from: f.from } : {}), ...(f.to ? { to: f.to } : {}), ...(f.note ? { note: f.note } : {}) } });
      downloadCsv(`contabilidade-${stamp()}.csv`, CSV_HEADERS, linesToCsv(res.lines));
      toast.success(`${res.lines.length} linha(s) enviadas e marcadas`);
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["accounting"] }),
        qc.invalidateQueries({ queryKey: ["invoices"] }),
        qc.invalidateQueries({ queryKey: ["movements"] }),
      ]);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Erro ao exportar");
    } finally {
      setBusy(false);
    }
  };

  const redownload = async (exportId: string, createdAt: string) => {
    try {
      const rows = await fetchExportLines({ data: { exportId } });
      downloadCsv(`contabilidade-${createdAt.slice(0, 10)}.csv`, CSV_HEADERS, linesToCsv(rows));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Erro ao descarregar");
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Contabilidade"
        description="Exporte as entradas (faturas e compras diretas) para a contabilidade em CSV. Depois de enviadas ficam marcadas e bloqueadas."
      />

      <section className="space-y-4 rounded-2xl border bg-card p-4 shadow-sm">
        <h2 className="flex items-center gap-2 text-lg font-bold">
          <Calculator className="size-5 text-primary" /> Por enviar
          <span className="text-sm font-normal text-muted-foreground">({lines.length})</span>
        </h2>
        <div className="grid gap-3 sm:grid-cols-3">
          <TextField label="De" type="date" value={f.from} onChange={(v) => setF({ ...f, from: v })} />
          <TextField label="Até" type="date" value={f.to} onChange={(v) => setF({ ...f, to: v })} />
          <TextField label="Nota (opcional)" value={f.note} onChange={(v) => setF({ ...f, note: v })} placeholder="ex.: Faturas de agosto" />
        </div>

        {pending.isLoading ? <p className="text-muted-foreground">A carregar…</p> : null}

        {!pending.isLoading && lines.length === 0 ? (
          <EmptyState>Não há entradas por enviar neste período.</EmptyState>
        ) : null}

        {lines.length > 0 ? (
          <>
            <div className="grid gap-3 sm:grid-cols-3">
              <Stat label="Valor s/ IVA" value={formatMoney(totals.net)} />
              <Stat label="IVA estimado" value={formatMoney(totals.vat)} />
              <Stat label="Total c/ IVA" value={formatMoney(totals.gross)} />
            </div>
            {withoutPrice > 0 ? (
              <p className="rounded-xl bg-accent/15 px-3 py-2 text-sm text-accent-foreground">
                {withoutPrice} linha(s) sem preço registado — serão exportadas com valor 0 €.
              </p>
            ) : null}
            <div className="overflow-x-auto rounded-xl border">
              <table className="w-full text-sm">
                <thead className="bg-secondary/60 text-left text-xs uppercase tracking-wide text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2">Data</th>
                    <th className="px-3 py-2">Documento</th>
                    <th className="px-3 py-2">Fornecedor</th>
                    <th className="px-3 py-2">Produto</th>
                    <th className="px-3 py-2 text-right">Qtd</th>
                    <th className="px-3 py-2 text-right">S/ IVA</th>
                    <th className="px-3 py-2 text-right">IVA</th>
                    <th className="px-3 py-2 text-right">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {lines.map((l) => (
                    <tr key={l.movementId}>
                      <td className="px-3 py-2 whitespace-nowrap">{formatDate(l.date)}</td>
                      <td className="px-3 py-2">
                        <Badge variant={l.documentType === "Fatura" ? "default" : "secondary"}>{l.documentType}</Badge>
                        {l.documentNumber ? <span className="ml-2 text-muted-foreground">{l.documentNumber}</span> : null}
                      </td>
                      <td className="px-3 py-2">
                        {l.supplier || "—"}
                        {l.nif ? <span className="block text-xs text-muted-foreground">NIF {l.nif}</span> : null}
                      </td>
                      <td className="px-3 py-2">{l.product}</td>
                      <td className="px-3 py-2 text-right whitespace-nowrap">
                        {formatQty(l.quantity)} {l.unit}
                      </td>
                      <td className="px-3 py-2 text-right">{formatMoney(l.net)}</td>
                      <td className="px-3 py-2 text-right">
                        {formatMoney(l.vat)} <span className="text-xs text-muted-foreground">({l.vatRate}%)</span>
                      </td>
                      <td className="px-3 py-2 text-right font-semibold">{formatMoney(l.gross)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="outline" className="h-12 gap-2" onClick={previewCsv}>
                <Download className="size-5" /> Pré-visualizar CSV
              </Button>
              <Button className="h-12 gap-2" onClick={exportAndMark} disabled={busy}>
                <Send className="size-5" /> {busy ? "A enviar…" : "Exportar e marcar como enviado"}
              </Button>
            </div>
          </>
        ) : null}
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-bold">Envios anteriores</h2>
        {(exportsList.data ?? []).length === 0 ? (
          <EmptyState>Ainda não foi feito nenhum envio.</EmptyState>
        ) : (
          <div className="overflow-x-auto rounded-2xl border bg-card shadow-sm">
            <table className="w-full text-sm">
              <thead className="bg-secondary/60 text-left text-xs uppercase tracking-wide text-muted-foreground">
                <tr>
                  <th className="px-4 py-3">Enviado em</th>
                  <th className="px-4 py-3">Período</th>
                  <th className="px-4 py-3">Por</th>
                  <th className="px-4 py-3 text-right">Linhas</th>
                  <th className="px-4 py-3 text-right">Total c/ IVA</th>
                  <th className="px-4 py-3">Nota</th>
                  <th className="px-4 py-3"></th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {(exportsList.data ?? []).map((e) => (
                  <tr key={e.id}>
                    <td className="px-4 py-3 whitespace-nowrap">{formatDateTime(e.created_at)}</td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      {e.period_from ? formatDate(e.period_from) : "…"} – {e.period_to ? formatDate(e.period_to) : "…"}
                    </td>
                    <td className="px-4 py-3">{e.exported_by?.name ?? "—"}</td>
                    <td className="px-4 py-3 text-right">{e.row_count}</td>
                    <td className="px-4 py-3 text-right font-semibold">{formatMoney(Number(e.total_amount))}</td>
                    <td className="px-4 py-3 text-muted-foreground">{e.note ?? ""}</td>
                    <td className="px-4 py-3 text-right">
                      <Button variant="outline" size="sm" className="h-10 gap-1" onClick={() => redownload(e.id, e.created_at)}>
                        <Download className="size-4" /> CSV
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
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
