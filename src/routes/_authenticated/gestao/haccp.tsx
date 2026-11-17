import { createFileRoute, Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, Check, Download, ShieldCheck, Thermometer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { PageHeader } from "@/components/app/form";
import { formatQty } from "@/components/app/exit-ui";
import { downloadCsv, formatDate, formatDateTime } from "@/lib/format";
import { NC_TYPE_LABEL, type NcType } from "@/lib/haccp";
import { fetchNonConformities, nonConformitiesQuery, receptionsQuery, type NonConformityRow } from "@/lib/queries";
import { NativeSelect, TextField } from "@/components/app/form";
import { resolveNonConformity } from "@/lib/haccp.functions";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/gestao/haccp")({
  head: () => ({ meta: [{ title: "Receção HACCP — Gestão de Stocks" }] }),
  component: HaccpPage,
});

function HaccpPage() {
  const [showResolved, setShowResolved] = useState(false);
  const receptions = useQuery(receptionsQuery());
  const ncs = useQuery(nonConformitiesQuery(!showResolved));

  const rows = receptions.data ?? [];
  const openCount = rows.reduce((n, r) => n + r.non_conformities.filter((nc) => !nc.resolved_at).length, 0);

  const exportCsv = () =>
    downloadCsv(
      `haccp-rececoes-${new Date().toISOString().slice(0, 10)}.csv`,
      ["Data", "Produto", "Fornecedor", "Quantidade", "Unidade", "Lote", "Validade", "Temp. transporte (°C)", "Embalagem", "Conforme", "Não conformidades", "Ação corretiva", "Assinado por (PIN)", "Registado por"],
      rows.map((r) => [
        formatDateTime(r.created_at),
        r.product?.name,
        r.supplier?.name,
        r.movement ? Number(r.movement.input_quantity) : null,
        r.movement?.input_unit,
        r.lot,
        r.expiry_date ? formatDate(r.expiry_date) : null,
        r.transport_temperature,
        r.packaging_status,
        r.conform ? "Sim" : "Não",
        r.non_conformities.map((nc) => nc.description).join(" | "),
        r.corrective_action,
        r.signed_by_name,
        r.staff?.name,
      ]),
    );

  return (
    <div className="space-y-6">
      <PageHeader
        title="Receção HACCP"
        description="Registos de verificação na receção de mercadorias e não conformidades."
        actions={
          <>
            <Button asChild variant="outline" className="h-12">
              <Link to="/gestao/entrada">Nova entrada</Link>
            </Button>
            <Button variant="outline" className="h-12 gap-2" onClick={exportCsv} disabled={rows.length === 0}>
              <Download className="size-5" /> Exportar receções (CSV)
            </Button>
          </>
        }
      />

      <div className="grid gap-3 sm:grid-cols-3">
        <Stat label="Receções registadas" value={rows.length} />
        <Stat label="Conformes" value={rows.filter((r) => r.conform).length} tone="success" />
        <Stat label="Não conformidades abertas" value={openCount} tone={openCount ? "danger" : undefined} />
      </div>

      <NcExport />

      <section className="rounded-2xl border bg-card shadow-sm">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-3">
          <h2 className="flex items-center gap-2 text-lg font-bold">
            <AlertTriangle className="size-5 text-accent" /> Não conformidades
          </h2>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={showResolved} onChange={(e) => setShowResolved(e.target.checked)} className="size-5 accent-primary" />
            Mostrar resolvidas
          </label>
        </header>
        {(ncs.data ?? []).length === 0 ? (
          <p className="px-5 py-8 text-center text-muted-foreground">
            {showResolved ? "Sem registos." : "Sem não conformidades por resolver."}
          </p>
        ) : (
          <ul className="divide-y">
            {(ncs.data ?? []).map((nc) => (
              <NcItem key={nc.id} nc={nc} />
            ))}
          </ul>
        )}
      </section>

      <section className="rounded-2xl border bg-card shadow-sm">
        <header className="border-b px-5 py-3">
          <h2 className="flex items-center gap-2 text-lg font-bold">
            <ShieldCheck className="size-5 text-primary" /> Histórico de receções
          </h2>
        </header>
        {rows.length === 0 ? (
          <p className="px-5 py-8 text-center text-muted-foreground">
            Ainda não há receções registadas. Registe uma <Link to="/gestao/entrada" className="font-semibold text-primary underline">entrada de stock</Link> ou confirme uma fatura.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-secondary/50 text-left">
                <tr>
                  <th className="px-4 py-2">Data</th>
                  <th className="px-4 py-2">Produto</th>
                  <th className="px-4 py-2">Fornecedor</th>
                  <th className="px-4 py-2">Qtd.</th>
                  <th className="px-4 py-2">Lote / Validade</th>
                  <th className="px-4 py-2">Temp.</th>
                  <th className="px-4 py-2">Embalagem</th>
                  <th className="px-4 py-2">Estado</th>
                  <th className="px-4 py-2">Assinado por</th>
                  <th className="px-4 py-2">Registado por</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {rows.map((r) => (
                  <tr key={r.id} className={cn(!r.conform && "bg-destructive/5")}>
                    <td className="whitespace-nowrap px-4 py-2 text-muted-foreground">{formatDateTime(r.created_at)}</td>
                    <td className="px-4 py-2 font-semibold">
                      {r.product?.name}
                      {r.product?.refrigerated ? <Thermometer className="ml-1 inline size-4 text-primary" aria-label="Refrigerado" /> : null}
                    </td>
                    <td className="px-4 py-2">{r.supplier?.name ?? "—"}</td>
                    <td className="whitespace-nowrap px-4 py-2">
                      {r.movement ? `${formatQty(Number(r.movement.input_quantity))} ${r.movement.input_unit}` : "—"}
                    </td>
                    <td className="whitespace-nowrap px-4 py-2">
                      {r.lot ?? "—"} {r.expiry_date ? <span className="text-muted-foreground">· {formatDate(r.expiry_date)}</span> : null}
                    </td>
                    <td className="px-4 py-2">{r.transport_temperature != null ? `${r.transport_temperature}°C` : "—"}</td>
                    <td className="px-4 py-2">{r.packaging_status === "boa" ? "Boa" : "Danificada"}</td>
                    <td className="px-4 py-2">
                      {r.conform ? (
                        <Badge className="bg-success/15 text-success hover:bg-success/15">Conforme</Badge>
                      ) : (
                        <Badge variant="destructive">{r.non_conformities.length} NC</Badge>
                      )}
                    </td>
                    <td className="px-4 py-2 font-semibold">{r.signed_by_name}</td>
                    <td className="px-4 py-2 text-muted-foreground">{r.staff?.name ?? "—"}</td>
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

function Stat({ label, value, tone }: { label: string; value: number; tone?: "success" | "danger" | undefined }) {
  return (
    <div className={cn("rounded-2xl border p-4", tone === "danger" && "border-destructive/40 bg-destructive/5", tone === "success" && "bg-success/5")}>
      <p className="text-sm font-semibold text-muted-foreground">{label}</p>
      <p className={cn("text-3xl font-bold", tone === "danger" && value > 0 && "text-destructive", tone === "success" && "text-success")}>{value}</p>
    </div>
  );
}

function NcItem({ nc }: { nc: NonConformityRow }) {
  const queryClient = useQueryClient();
  const resolve = useServerFn(resolveNonConformity);
  const [action, setAction] = useState(nc.corrective_action ?? "");
  const [busy, setBusy] = useState(false);
  const resolved = !!nc.resolved_at;

  const onResolve = async () => {
    if (action.trim().length < 2) {
      toast.error("Indique a ação corretiva");
      return;
    }
    setBusy(true);
    try {
      await resolve({ data: { id: nc.id, correctiveAction: action.trim() } });
      toast.success("Não conformidade resolvida");
      await queryClient.invalidateQueries({ queryKey: ["haccp"] });
    } catch (err) {
      console.error(err);
      toast.error(err instanceof Error && err.message ? err.message : "Não foi possível resolver");
    } finally {
      setBusy(false);
    }
  };

  return (
    <li className="flex flex-col gap-3 px-5 py-4 lg:flex-row lg:items-center">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={resolved ? "outline" : "destructive"}>{NC_TYPE_LABEL[nc.type as NcType] ?? nc.type}</Badge>
          <span className="font-semibold">{nc.product?.name ?? nc.equipment?.name ?? "—"}</span>
          {nc.reception?.supplier?.name ? <span className="text-sm text-muted-foreground">· {nc.reception.supplier.name}</span> : null}
          {nc.reception?.lot ? <span className="text-sm text-muted-foreground">· Lote {nc.reception.lot}</span> : null}
        </div>
        <p className="mt-1">{nc.description}</p>
        <p className="text-xs text-muted-foreground">
          {formatDateTime(nc.created_at)} · {nc.staff?.name}
          {resolved ? ` · resolvida em ${formatDateTime(nc.resolved_at!)} por ${nc.resolved_by?.name ?? "—"}` : ""}
        </p>
        {resolved && nc.corrective_action ? <p className="mt-1 text-sm"><strong>Ação:</strong> {nc.corrective_action}</p> : null}
      </div>
      {!resolved && (
        <div className="flex gap-2 lg:w-96">
          <Input value={action} onChange={(e) => setAction(e.target.value)} placeholder="Ação corretiva" className="h-12" />
          <Button className="h-12 gap-1" onClick={onResolve} disabled={busy}>
            <Check className="size-5" /> Resolver
          </Button>
        </div>
      )}
    </li>
  );
}

const SOURCE_LABEL: Record<string, string> = { rececao: "Receção", temperatura: "Temperatura de equipamento" };

/** Exportação das não conformidades de um período, para auditoria. */
function NcExport() {
  const today = new Date().toISOString().slice(0, 10);
  const monthStart = today.slice(0, 8) + "01";
  const [from, setFrom] = useState(monthStart);
  const [to, setTo] = useState(today);
  const [status, setStatus] = useState<"todas" | "abertas" | "resolvidas">("todas");
  const [busy, setBusy] = useState(false);

  const run = async () => {
    if (!from || !to || from > to) {
      toast.error("Período inválido");
      return;
    }
    setBusy(true);
    try {
      const rows = await fetchNonConformities({ from, to, status });
      if (rows.length === 0) {
        toast.info("Sem não conformidades nesse período.");
        return;
      }
      downloadCsv(
        `nao-conformidades-${from}-a-${to}.csv`,
        ["Data", "Origem", "Tipo", "Descrição", "Produto / equipamento", "Fornecedor", "Lote", "Registada por", "Estado", "Ação corretiva", "Resolvida em", "Resolvida por"],
        rows.map((nc) => [
          formatDateTime(nc.created_at),
          SOURCE_LABEL[nc.source] ?? nc.source,
          NC_TYPE_LABEL[nc.type as NcType] ?? nc.type,
          nc.description,
          nc.product?.name ?? nc.equipment?.name ?? "",
          nc.reception?.supplier?.name ?? "",
          nc.reception?.lot ?? "",
          nc.staff?.name ?? "",
          nc.resolved_at ? "Resolvida" : "Aberta",
          nc.corrective_action ?? "",
          nc.resolved_at ? formatDateTime(nc.resolved_at) : "",
          nc.resolved_by?.name ?? "",
        ]),
      );
      toast.success(`${rows.length} não conformidade(s) exportada(s)`);
    } catch (err) {
      console.error(err);
      toast.error("Não foi possível exportar");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="rounded-2xl border bg-card p-5 shadow-sm">
      <h2 className="mb-3 flex items-center gap-2 text-lg font-bold">
        <Download className="size-5 text-primary" /> Exportar não conformidades
      </h2>
      <div className="flex flex-wrap items-end gap-3">
        <TextField label="De" type="date" value={from} onChange={setFrom} />
        <TextField label="Até" type="date" value={to} onChange={setTo} />
        <NativeSelect
          label="Estado"
          value={status}
          onChange={(v) => setStatus(v as typeof status)}
          options={[
            { value: "todas", label: "Todas" },
            { value: "abertas", label: "Só abertas" },
            { value: "resolvidas", label: "Só resolvidas" },
          ]}
        />
        <Button className="h-11 gap-2" onClick={run} disabled={busy}>
          <Download className="size-5" /> Exportar CSV
        </Button>
      </div>
    </section>
  );
}
