import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Download, FileSpreadsheet, Lock } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { PageHeader, TextField } from "@/components/app/form";
import { supabase } from "@/integrations/supabase/client";
import { formatDate, formatDateTime, formatMoney } from "@/lib/format";
import { todayLisbon } from "@/lib/dates";
import { buildAccountingWorkbook, exportFileName, type ExportData } from "@/lib/accounting";
import {
  createAccountingExport,
  getAccountingExport,
  previewAccountingExport,
} from "@/lib/accounting.functions";

export const Route = createFileRoute("/_authenticated/gestao/exportacao")({
  head: () => ({ meta: [{ title: "Contabilidade — Gestão de Stocks" }] }),
  component: AccountingExportPage,
});

/** Mês anterior (em Lisboa): [primeiro dia, último dia]. */
function previousMonth(): [string, string] {
  const [y, m] = todayLisbon().split("-").map(Number) as [number, number];
  const first = new Date(Date.UTC(y, m - 2, 1));
  const last = new Date(Date.UTC(y, m - 1, 0));
  return [first.toISOString().slice(0, 10), last.toISOString().slice(0, 10)];
}

/** Gera o Excel (várias folhas) e descarrega-o. */
async function downloadWorkbook(data: ExportData) {
  const XLSX = await import("xlsx");
  const wb = XLSX.utils.book_new();
  for (const sheet of buildAccountingWorkbook(data)) {
    const ws = XLSX.utils.aoa_to_sheet(sheet.rows);
    const widths = sheet.rows.reduce<number[]>((w, row) => {
      row.forEach((c, i) => (w[i] = Math.min(60, Math.max(w[i] ?? 8, String(c ?? "").length + 2))));
      return w;
    }, []);
    ws["!cols"] = widths.map((wch) => ({ wch }));
    XLSX.utils.book_append_sheet(wb, ws, sheet.name);
  }
  const buf = XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
  const url = URL.createObjectURL(
    new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = exportFileName(data.export);
  a.click();
  URL.revokeObjectURL(url);
}

type ExportRow = {
  id: string;
  period_from: string;
  period_to: string;
  row_count: number;
  total_amount: number;
  note: string | null;
  created_at: string;
  staff: { name: string } | null;
};

function AccountingExportPage() {
  const queryClient = useQueryClient();
  const [defFrom, defTo] = previousMonth();
  const [from, setFrom] = useState(defFrom);
  const [to, setTo] = useState(defTo);
  const [note, setNote] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  const preview = useServerFn(previewAccountingExport);
  const create = useServerFn(createAccountingExport);
  const fetchExport = useServerFn(getAccountingExport);

  const validPeriod =
    /^\d{4}-\d{2}-\d{2}$/.test(from) && /^\d{4}-\d{2}-\d{2}$/.test(to) && from <= to;
  const summary = useQuery({
    queryKey: ["accounting-preview", from, to],
    enabled: validPeriod,
    queryFn: () => preview({ data: { from, to } }),
  });
  const history = useQuery({
    queryKey: ["accounting-exports"],
    queryFn: async (): Promise<ExportRow[]> => {
      const { data, error } = await supabase
        .from("accounting_exports")
        .select(
          "id, period_from, period_to, row_count, total_amount, note, created_at, staff:staff(name)",
        )
        .order("created_at", { ascending: false })
        .limit(100);
      if (error) throw error;
      return (data ?? []) as unknown as ExportRow[];
    },
  });

  const download = async (exportId: string) => {
    setBusy(exportId);
    try {
      await downloadWorkbook(await fetchExport({ data: { exportId } }));
    } catch (e) {
      toast.error(
        e instanceof Error && e.message ? e.message : "Não foi possível gerar o ficheiro",
      );
    } finally {
      setBusy(null);
    }
  };

  const doExport = async () => {
    setBusy("new");
    try {
      const { exportId } = await create({ data: { from, to, ...(note.trim() ? { note: note.trim() } : {}) } });
      setConfirming(false);
      setNote("");
      await downloadWorkbook(await fetchExport({ data: { exportId } }));
      toast.success(
        "Exportação criada e ficheiro descarregado. As faturas ficaram marcadas como enviadas.",
      );
      await queryClient.invalidateQueries({ queryKey: ["accounting-preview"] });
      await queryClient.invalidateQueries({ queryKey: ["accounting-exports"] });
      await queryClient.invalidateQueries({ queryKey: ["invoices"] });
    } catch (e) {
      toast.error(e instanceof Error && e.message ? e.message : "Não foi possível exportar");
    } finally {
      setBusy(null);
    }
  };

  const s = summary.data;
  return (
    <div>
      <PageHeader
        title="Contabilidade"
        description="Exporta para a contabilidade as faturas de compra confirmadas de um período (com bases e IVA) e os consumos ao custo médio. As faturas exportadas ficam marcadas como enviadas e deixam de poder ser anuladas ou alteradas."
      />

      <section className="mb-6 rounded-2xl border bg-card p-5 shadow-sm">
        <h2 className="mb-3 flex items-center gap-2 text-lg font-bold">
          <FileSpreadsheet className="size-5" /> Nova exportação
        </h2>
        <div className="grid gap-3 sm:grid-cols-3">
          <TextField label="De" type="date" value={from} onChange={setFrom} />
          <TextField label="Até" type="date" value={to} onChange={setTo} />
          <TextField
            label="Nota (opcional)"
            value={note}
            onChange={setNote}
            placeholder="ex.: enviado ao gabinete em …"
          />
        </div>
        {!validPeriod ? (
          <p className="mt-3 text-sm text-destructive">Indique um período válido.</p>
        ) : s ? (
          <div className="mt-4 space-y-1 text-sm" data-testid="accounting-preview">
            <p>
              <strong>{s.toExport}</strong> fatura(s) confirmada(s) por exportar
              {s.toExport ? ` · ${formatMoney(s.toExportTotal)}` : ""}.
            </p>
            {s.alreadyExported ? (
              <p className="text-muted-foreground">
                {s.alreadyExported} já foram exportadas antes (não entram outra vez).
              </p>
            ) : null}
            {s.drafts ? (
              <p className="text-accent">
                Atenção: {s.drafts} fatura(s) do período ainda em rascunho não entram — confirme-as
                ou anule-as primeiro.
              </p>
            ) : null}
            {s.withoutTotal ? (
              <p className="text-accent">{s.withoutTotal} fatura(s) sem total registado.</p>
            ) : null}
          </div>
        ) : null}
        <Button
          className="mt-4 h-12 gap-2"
          disabled={!validPeriod || !s?.toExport || !!busy}
          onClick={() => setConfirming(true)}
        >
          <Lock className="!size-5" /> Exportar e marcar como enviadas
        </Button>
      </section>

      <section className="overflow-x-auto rounded-2xl border bg-card shadow-sm">
        <h2 className="border-b px-5 py-3 text-lg font-bold">Exportações feitas</h2>
        <table className="w-full text-sm">
          <thead className="bg-secondary/60 text-left text-xs uppercase tracking-wide text-muted-foreground">
            <tr>
              <th className="px-4 py-3">Exportado em</th>
              <th className="px-4 py-3">Período</th>
              <th className="px-4 py-3">Faturas</th>
              <th className="px-4 py-3">Total</th>
              <th className="px-4 py-3">Por</th>
              <th className="px-4 py-3"></th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {(history.data ?? []).map((e) => (
              <tr key={e.id}>
                <td className="whitespace-nowrap px-4 py-2.5">{formatDateTime(e.created_at)}</td>
                <td className="whitespace-nowrap px-4 py-2.5">
                  {formatDate(e.period_from)} a {formatDate(e.period_to)}
                  {e.note ? (
                    <span className="block text-xs text-muted-foreground">{e.note}</span>
                  ) : null}
                </td>
                <td className="px-4 py-2.5">{e.row_count}</td>
                <td className="whitespace-nowrap px-4 py-2.5">
                  {formatMoney(Number(e.total_amount))}
                </td>
                <td className="px-4 py-2.5">{e.staff?.name ?? "—"}</td>
                <td className="px-2 py-2.5 text-right">
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-9 gap-1"
                    onClick={() => void download(e.id)}
                    disabled={!!busy}
                  >
                    <Download className="!size-4" /> Descarregar
                  </Button>
                </td>
              </tr>
            ))}
            {history.data && history.data.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-8 text-center text-muted-foreground">
                  Ainda não houve exportações.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </section>

      <Dialog open={confirming} onOpenChange={setConfirming}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Exportar {s?.toExport ?? 0} fatura(s)?</DialogTitle>
            <DialogDescription>
              Período de {formatDate(from)} a {formatDate(to)}. As faturas ficam marcadas como
              enviadas para a contabilidade e deixam de poder ser anuladas ou alteradas. O ficheiro
              Excel é descarregado agora e pode ser descarregado de novo mais tarde.
            </DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2">
            <Button variant="outline" className="h-11" onClick={() => setConfirming(false)}>
              Cancelar
            </Button>
            <Button className="h-11" onClick={() => void doExport()} disabled={busy === "new"}>
              {busy === "new" ? "A exportar…" : "Exportar"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
