import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { ClipboardCheck, Download, Plus } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { NativeSelect, PageHeader, TextField } from "@/components/app/form";
import { downloadCsv, formatDateTime } from "@/lib/format";
import { FREQ_LABEL } from "@/lib/haccp";
import { cleaningLogsQuery, cleaningTasksQuery, daysAgoIso, zonesQuery, type CleaningTask } from "@/lib/queries";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/gestao/limpezas")({
  head: () => ({ meta: [{ title: "Limpezas — Gestão de Stocks" }] }),
  component: CleaningAdminPage,
});

const PERIODS = [
  { value: "7", label: "Últimos 7 dias" },
  { value: "30", label: "Últimos 30 dias" },
  { value: "90", label: "Últimos 90 dias" },
];

function CleaningAdminPage() {
  const [days, setDays] = useState("7");
  const [zoneFilter, setZoneFilter] = useState("");
  const zones = useQuery(zonesQuery(true));
  const tasks = useQuery(cleaningTasksQuery(true));
  const logs = useQuery(cleaningLogsQuery(daysAgoIso(Number(days)), 2000));

  const rows = (logs.data ?? []).filter((l) => !zoneFilter || l.zone_id === zoneFilter);
  const todayIso = daysAgoIso(0);
  const activeZones = (zones.data ?? []).filter((z) => z.active);
  const zonesToday = new Set((logs.data ?? []).filter((l) => l.created_at >= todayIso).map((l) => l.zone_id));
  const zonesMissing = activeZones.filter((z) => !zonesToday.has(z.id));

  const exportCsv = () =>
    downloadCsv(
      `limpezas-${new Date().toISOString().slice(0, 10)}.csv`,
      ["Data/hora", "Zona", "Tarefa", "Frequência", "Feito por", "Observação"],
      rows.map((l) => [formatDateTime(l.created_at), l.zone?.name, l.task?.name, FREQ_LABEL[l.task?.frequency ?? ""] ?? l.task?.frequency, l.staff?.name, l.note]),
    );

  return (
    <div className="space-y-6">
      <PageHeader
        title="Limpezas"
        description="Registos de limpeza por zona e tarefas configuradas."
        actions={
          <>
            <Button asChild variant="outline" className="h-12">
              <Link to="/limpezas">Registar agora</Link>
            </Button>
            <Button variant="outline" className="h-12 gap-2" onClick={exportCsv} disabled={rows.length === 0}>
              <Download className="size-5" /> Exportar CSV
            </Button>
          </>
        }
      />

      <div className="grid gap-3 sm:grid-cols-3">
        <Stat label="Registos no período" value={rows.length} />
        <Stat label="Zonas limpas hoje" value={activeZones.length - zonesMissing.length} tone="success" />
        <Stat label="Zonas sem registo hoje" value={zonesMissing.length} tone={zonesMissing.length ? "danger" : "success"} />
      </div>
      {zonesMissing.length > 0 ? (
        <p className="rounded-2xl border border-accent/40 bg-accent/5 p-4 text-sm">
          Sem registo hoje: <strong>{zonesMissing.map((z) => z.name).join(", ")}</strong>.
        </p>
      ) : null}

      <section className="rounded-2xl border bg-card shadow-sm">
        <header className="flex flex-wrap items-end justify-between gap-3 border-b px-5 py-3">
          <h2 className="flex items-center gap-2 text-lg font-bold">
            <ClipboardCheck className="size-5 text-primary" /> Histórico
          </h2>
          <div className="flex flex-wrap gap-2">
            <NativeSelect label="Período" value={days} onChange={setDays} options={PERIODS} className="min-w-44" />
            <NativeSelect
              label="Zona"
              value={zoneFilter}
              onChange={setZoneFilter}
              placeholder="Todas"
              options={(zones.data ?? []).map((z) => ({ value: z.id, label: z.name }))}
              className="min-w-44"
            />
          </div>
        </header>
        {rows.length === 0 ? (
          <p className="px-5 py-8 text-center text-muted-foreground">Sem registos neste período.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-secondary/50 text-left">
                <tr>
                  <th className="px-4 py-2">Data</th>
                  <th className="px-4 py-2">Zona</th>
                  <th className="px-4 py-2">Tarefa</th>
                  <th className="px-4 py-2">Frequência</th>
                  <th className="px-4 py-2">Feito por</th>
                  <th className="px-4 py-2">Observação</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {rows.map((l) => (
                  <tr key={l.id}>
                    <td className="whitespace-nowrap px-4 py-2 text-muted-foreground">{formatDateTime(l.created_at)}</td>
                    <td className="px-4 py-2 font-semibold">{l.zone?.name ?? "—"}</td>
                    <td className="px-4 py-2">{l.task?.name}</td>
                    <td className="px-4 py-2"><Badge variant="outline">{FREQ_LABEL[l.task?.frequency ?? ""] ?? l.task?.frequency}</Badge></td>
                    <td className="px-4 py-2">{l.staff?.name}</td>
                    <td className="px-4 py-2 text-muted-foreground">{l.note ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <TaskSettings tasks={tasks.data ?? []} zones={(zones.data ?? []).map((z) => ({ id: z.id, name: z.name }))} />
    </div>
  );
}

function TaskSettings({ tasks, zones }: { tasks: CleaningTask[]; zones: { id: string; name: string }[] }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [freq, setFreq] = useState("diaria");
  const [zoneId, setZoneId] = useState("");

  const add = useMutation({
    mutationFn: async () => {
      if (!name.trim()) throw new Error("Indique o nome da tarefa");
      const { error } = await supabase.from("cleaning_tasks").insert({ name: name.trim(), frequency: freq, zone_id: zoneId || null, sort_order: tasks.length + 1 });
      if (error) throw error;
    },
    onSuccess: () => {
      setName("");
      queryClient.invalidateQueries({ queryKey: ["cleaning", "tasks"] });
      toast.success("Tarefa adicionada");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const toggle = useMutation({
    mutationFn: async ({ id, active }: { id: string; active: boolean }) => {
      const { error } = await supabase.from("cleaning_tasks").update({ active }).eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["cleaning", "tasks"] }),
    onError: () => toast.error("Não foi possível guardar"),
  });

  const zoneName = (id: string | null) => (id ? zones.find((z) => z.id === id)?.name ?? "—" : "Todas as zonas");

  return (
    <section className="rounded-2xl border bg-card p-5 shadow-sm">
      <h3 className="mb-3 text-lg font-bold">Tarefas de limpeza</h3>
      <form
        className="mb-4 grid gap-3 sm:grid-cols-[2fr_1fr_1fr_auto] sm:items-end"
        onSubmit={(e) => {
          e.preventDefault();
          add.mutate();
        }}
      >
        <TextField label="Nova tarefa" value={name} onChange={setName} placeholder="ex.: Desinfetar cadeiras de rodas" />
        <NativeSelect label="Frequência" value={freq} onChange={setFreq} options={Object.entries(FREQ_LABEL).map(([value, label]) => ({ value, label }))} />
        <NativeSelect label="Zona" value={zoneId} onChange={setZoneId} placeholder="Todas as zonas" options={zones.map((z) => ({ value: z.id, label: z.name }))} />
        <Button type="submit" className="h-11" disabled={add.isPending}>
          <Plus className="!size-5" /> Adicionar
        </Button>
      </form>
      <ul className="divide-y">
        {tasks.map((t) => (
          <li key={t.id} className={cn("flex flex-wrap items-center gap-3 py-2", !t.active && "opacity-60")}>
            <div className="min-w-40 flex-1">
              <p className={cn("font-semibold", !t.active && "line-through")}>{t.name}</p>
              <p className="text-xs text-muted-foreground">
                {FREQ_LABEL[t.frequency] ?? t.frequency} · {zoneName(t.zone_id)}
              </p>
            </div>
            <Button type="button" variant="outline" size="sm" className="h-10" onClick={() => toggle.mutate({ id: t.id, active: !t.active })}>
              {t.active ? "Desativar" : "Reativar"}
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Stat({ label, value, tone }: { label: string; value: number; tone?: "success" | "danger" | undefined }) {
  return (
    <div className={cn("rounded-2xl border p-4", tone === "danger" && value > 0 && "border-destructive/40 bg-destructive/5", tone === "success" && "bg-success/5")}>
      <p className="text-sm font-semibold text-muted-foreground">{label}</p>
      <p className={cn("text-3xl font-bold", tone === "danger" && value > 0 && "text-destructive", tone === "success" && "text-success")}>{value}</p>
    </div>
  );
}
