import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { NativeSelect, PageHeader, TextField } from "@/components/app/form";
import { supabase } from "@/integrations/supabase/client";
import { downloadCsv, formatDateTime } from "@/lib/format";
import { lisbonDayEndExclusiveIso, lisbonDayStartIso, todayLisbon } from "@/lib/dates";

export const Route = createFileRoute("/_authenticated/gestao/atividade")({
  head: () => ({ meta: [{ title: "Registo de atividade — Gestão de Stocks" }] }),
  component: ActivityPage,
});

/** Ações registadas (S12/B17): pelo servidor (login, funcionários) e por triggers (faturas, inventário, HACCP). */
const ACTION_LABEL: Record<string, string> = {
  login: "Entrada na aplicação",
  pin_changed: "PIN alterado",
  staff_created: "Funcionário criado",
  staff_updated: "Funcionário alterado",
  provisional_pins_issued: "Códigos provisórios gerados",
  own_phone_set: "Telemóvel próprio registado",
  totp_enrolled: "App autenticadora associada",
  totp_reset: "App autenticadora reposta",
  provisional_code_viewed: "Código provisório consultado",
  invoice_confirmed: "Fatura confirmada",
  invoice_cancelled: "Fatura anulada",
  inventory_closed: "Inventário fechado",
  haccp_settings_changed: "Limites HACCP alterados",
  accounting_export: "Exportação para a contabilidade",
  export_report_residents: "Exportação: consumo por utente",
  export_movements_with_residents: "Exportação: movimentos com utentes",
};

type Row = {
  id: string;
  action: string;
  details: Record<string, unknown> | null;
  created_at: string;
  staff: { name: string } | null;
};

const ROLE: Record<string, string> = {
  auxiliar: "Auxiliar",
  cozinha: "Cozinha",
  responsavel: "Responsável",
};

type Details = {
  provisional?: boolean;
  name?: string;
  roles?: string[];
  active?: boolean;
  phoneChanged?: boolean;
  all?: boolean;
  staff?: { name: string }[];
  phone?: string;
  invoiceNumber?: string;
  supplier?: string;
  previousStatus?: string;
  warehouse?: string;
  adjustments?: number;
  refrigeratedMaxTemp?: { from: number; to: number };
  shortExpiryDays?: { from: number; to: number };
  from?: string;
  to?: string;
  invoices?: number;
};

/** Resumo legível dos detalhes de cada ação. */
function describe(r: Row): string {
  const d = (r.details ?? {}) as Details;
  switch (r.action) {
    case "login":
      return d.provisional ? "com código provisório" : "";
    case "staff_created":
      return `${d.name ?? ""}${d.roles ? ` · ${d.roles.map((x) => ROLE[x] ?? x).join(", ")}` : ""}`;
    case "staff_updated": {
      const parts: string[] = [];
      if (d.name) parts.push(`nome «${d.name}»`);
      if (d.active === false) parts.push("desativado");
      if (d.active === true) parts.push("ativo");
      if (d.roles) parts.push(`perfis: ${d.roles.map((x) => ROLE[x] ?? x).join(", ")}`);
      if (d.phoneChanged) parts.push("telemóvel");
      return parts.join(" · ");
    }
    case "provisional_pins_issued":
      return d.all
        ? `para todos (${(d.staff ?? []).length})`
        : (d.staff ?? []).map((s) => s.name).join(", ");
    case "own_phone_set":
      return d.phone ?? "";
    case "totp_reset":
    case "provisional_code_viewed":
      return d.name ?? "";
    case "invoice_confirmed":
    case "invoice_cancelled":
      return [
        d.invoiceNumber,
        d.supplier,
        d.previousStatus && r.action === "invoice_cancelled" ? `estava ${d.previousStatus}` : null,
      ]
        .filter(Boolean)
        .join(" · ");
    case "accounting_export":
      return `${d.from} a ${d.to} · ${d.invoices ?? 0} fatura(s)`;
    case "inventory_closed":
      return `${d.warehouse ?? ""} · ${d.adjustments ?? 0} acerto(s)`;
    case "haccp_settings_changed":
      return `refrigerados ${d.refrigeratedMaxTemp?.from}→${d.refrigeratedMaxTemp?.to} °C · validade curta ${d.shortExpiryDays?.from}→${d.shortExpiryDays?.to} dias`;
    default:
      return d.from || d.to ? `período ${d.from ?? "…"} a ${d.to ?? "…"}` : "";
  }
}

function ActivityPage() {
  const [action, setAction] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState(todayLisbon());

  const logs = useQuery({
    queryKey: ["access-logs", action, from, to],
    queryFn: async (): Promise<Row[]> => {
      let q = supabase
        .from("access_logs")
        .select("id, action, details, created_at, staff:staff(name)")
        .order("created_at", { ascending: false })
        .limit(500);
      if (action) q = q.eq("action", action);
      if (from) q = q.gte("created_at", lisbonDayStartIso(from));
      if (to) q = q.lt("created_at", lisbonDayEndExclusiveIso(to));
      const { data, error } = await q;
      if (error) throw error;
      return (data ?? []) as unknown as Row[];
    },
  });
  const rows = logs.data ?? [];

  const exportCsv = () =>
    downloadCsv(
      `registo-atividade-${todayLisbon()}.csv`,
      ["Data/hora", "Quem", "Ação", "Detalhes"],
      rows.map((r) => [
        formatDateTime(r.created_at),
        r.staff?.name ?? "—",
        ACTION_LABEL[r.action] ?? r.action,
        describe(r),
      ]),
    );

  return (
    <div>
      <PageHeader
        title="Registo de atividade"
        description="Entradas na aplicação, funcionários e códigos, faturas confirmadas e anuladas, inventários fechados, limites HACCP e exportações com dados de utentes. Não pode ser alterado nem apagado."
        actions={
          <Button
            variant="outline"
            className="h-11 gap-2"
            onClick={exportCsv}
            disabled={rows.length === 0}
          >
            <Download className="!size-5" /> Exportar CSV
          </Button>
        }
      />
      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <NativeSelect
          label="Ação"
          value={action}
          onChange={setAction}
          placeholder="Todas"
          options={Object.entries(ACTION_LABEL).map(([value, label]) => ({ value, label }))}
        />
        <TextField label="De" type="date" value={from} onChange={setFrom} />
        <TextField label="Até" type="date" value={to} onChange={setTo} />
      </div>
      <div className="overflow-x-auto rounded-2xl border bg-card shadow-sm">
        <table className="w-full text-sm">
          <thead className="bg-secondary/60 text-left text-xs uppercase tracking-wide text-muted-foreground">
            <tr>
              <th className="px-4 py-3">Data/hora</th>
              <th className="px-4 py-3">Quem</th>
              <th className="px-4 py-3">Ação</th>
              <th className="px-4 py-3">Detalhes</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="whitespace-nowrap px-4 py-2.5">{formatDateTime(r.created_at)}</td>
                <td className="px-4 py-2.5 font-semibold">{r.staff?.name ?? "—"}</td>
                <td className="px-4 py-2.5">{ACTION_LABEL[r.action] ?? r.action}</td>
                <td className="px-4 py-2.5 text-muted-foreground">{describe(r)}</td>
              </tr>
            ))}
            {rows.length === 0 && !logs.isLoading ? (
              <tr>
                <td colSpan={4} className="px-4 py-10 text-center text-muted-foreground">
                  Sem registos no período.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
      {rows.length === 500 ? (
        <p className="mt-2 text-sm text-muted-foreground">
          A mostrar os 500 registos mais recentes; restrinja o período para ver mais antigos.
        </p>
      ) : null}
    </div>
  );
}
