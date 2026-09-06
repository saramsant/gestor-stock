import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, Download, Plus, Thermometer } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { NativeSelect, PageHeader, TextField, toNum } from "@/components/app/form";
import { downloadCsv, formatDateTime } from "@/lib/format";
import { daysAgoIso, equipmentQuery, temperaturesQuery, type Equipment } from "@/lib/queries";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/gestao/temperaturas")({
  head: () => ({ meta: [{ title: "Temperaturas — Gestão de Stocks" }] }),
  component: TemperaturesAdminPage,
});

const PERIODS = [
  { value: "7", label: "Últimos 7 dias" },
  { value: "30", label: "Últimos 30 dias" },
  { value: "90", label: "Últimos 90 dias" },
];

function TemperaturesAdminPage() {
  const [days, setDays] = useState("7");
  const [equipmentFilter, setEquipmentFilter] = useState("");
  const equipment = useQuery(equipmentQuery(true));
  const readings = useQuery(temperaturesQuery(daysAgoIso(Number(days)), 2000));

  const rows = (readings.data ?? []).filter((r) => !equipmentFilter || r.equipment_id === equipmentFilter);
  const outCount = rows.filter((r) => !r.in_range).length;
  const activeEq = (equipment.data ?? []).filter((e) => e.active);
  const todayIso = daysAgoIso(0);
  const missingToday = activeEq.filter((e) => !(readings.data ?? []).some((r) => r.equipment_id === e.id && r.created_at >= todayIso));

  const exportCsv = () =>
    downloadCsv(
      `temperaturas-${new Date().toISOString().slice(0, 10)}.csv`,
      ["Data/hora", "Equipamento", "Temperatura (°C)", "Mínimo", "Máximo", "Dentro dos limites", "Registado por", "Observação"],
      rows.map((r) => [
        formatDateTime(r.created_at),
        r.equipment?.name,
        Number(r.temperature),
        r.equipment ? Number(r.equipment.min_temp) : null,
        r.equipment ? Number(r.equipment.max_temp) : null,
        r.in_range ? "Sim" : "Não",
        r.staff?.name,
        r.note,
      ]),
    );

  return (
    <div className="space-y-6">
      <PageHeader
        title="Temperaturas"
        description="Histórico das leituras de equipamentos e limites configurados."
        actions={
          <>
            <Button asChild variant="outline" className="h-12">
              <Link to="/temperaturas">Registar agora</Link>
            </Button>
            <Button variant="outline" className="h-12 gap-2" onClick={exportCsv} disabled={rows.length === 0}>
              <Download className="size-5" /> Exportar CSV
            </Button>
          </>
        }
      />

      <div className="grid gap-3 sm:grid-cols-3">
        <Stat label="Leituras no período" value={rows.length} />
        <Stat label="Fora dos limites" value={outCount} tone={outCount ? "danger" : "success"} />
        <Stat label="Sem leitura hoje" value={missingToday.length} tone={missingToday.length ? "danger" : "success"} />
      </div>

      {missingToday.length > 0 ? (
        <div className="flex items-start gap-2 rounded-2xl border border-accent/40 bg-accent/5 p-4 text-sm">
          <AlertTriangle className="mt-0.5 size-5 shrink-0 text-accent" />
          <p>
            Ainda sem leitura hoje: <strong>{missingToday.map((e) => e.name).join(", ")}</strong>.
          </p>
        </div>
      ) : null}

      <section className="rounded-2xl border bg-card shadow-sm">
        <header className="flex flex-wrap items-end justify-between gap-3 border-b px-5 py-3">
          <h2 className="flex items-center gap-2 text-lg font-bold">
            <Thermometer className="size-5 text-primary" /> Histórico
          </h2>
          <div className="flex flex-wrap gap-2">
            <NativeSelect label="Período" value={days} onChange={setDays} options={PERIODS} className="min-w-44" />
            <NativeSelect
              label="Equipamento"
              value={equipmentFilter}
              onChange={setEquipmentFilter}
              placeholder="Todos"
              options={(equipment.data ?? []).map((e) => ({ value: e.id, label: e.name }))}
              className="min-w-44"
            />
          </div>
        </header>
        {rows.length === 0 ? (
          <p className="px-5 py-8 text-center text-muted-foreground">Sem leituras neste período.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-secondary/50 text-left">
                <tr>
                  <th className="px-4 py-2">Data</th>
                  <th className="px-4 py-2">Equipamento</th>
                  <th className="px-4 py-2">Temp.</th>
                  <th className="px-4 py-2">Limites</th>
                  <th className="px-4 py-2">Estado</th>
                  <th className="px-4 py-2">Registado por</th>
                  <th className="px-4 py-2">Observação</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {rows.map((r) => (
                  <tr key={r.id} className={cn(!r.in_range && "bg-destructive/5")}>
                    <td className="whitespace-nowrap px-4 py-2 text-muted-foreground">{formatDateTime(r.created_at)}</td>
                    <td className="px-4 py-2 font-semibold">{r.equipment?.name}</td>
                    <td className={cn("px-4 py-2 font-bold", !r.in_range && "text-destructive")}>{Number(r.temperature)}°C</td>
                    <td className="whitespace-nowrap px-4 py-2 text-muted-foreground">
                      {r.equipment ? `${Number(r.equipment.min_temp)} a ${Number(r.equipment.max_temp)}°C` : "—"}
                    </td>
                    <td className="px-4 py-2">
                      {r.in_range ? <Badge className="bg-success/15 text-success hover:bg-success/15">OK</Badge> : <Badge variant="destructive">Fora</Badge>}
                    </td>
                    <td className="px-4 py-2">{r.staff?.name}</td>
                    <td className="px-4 py-2 text-muted-foreground">{r.note ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <EquipmentSettings equipment={equipment.data ?? []} />
    </div>
  );
}

function EquipmentSettings({ equipment }: { equipment: Equipment[] }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [location, setLocation] = useState("");
  const [minT, setMinT] = useState("0");
  const [maxT, setMaxT] = useState("5");

  const add = useMutation({
    mutationFn: async () => {
      if (!name.trim()) throw new Error("Indique o nome do equipamento");
      const min = toNum(minT, NaN);
      const max = toNum(maxT, NaN);
      if (!Number.isFinite(min) || !Number.isFinite(max) || min >= max) throw new Error("Limites inválidos (mínimo deve ser inferior ao máximo)");
      const { error } = await supabase.from("equipment").insert({
        name: name.trim(),
        location: location.trim() || null,
        min_temp: min,
        max_temp: max,
        sort_order: equipment.length + 1,
      });
      if (error) throw error;
    },
    onSuccess: () => {
      setName("");
      setLocation("");
      queryClient.invalidateQueries({ queryKey: ["equipment"] });
      toast.success("Equipamento adicionado");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const update = useMutation({
    mutationFn: async (patch: { id: string } & Partial<Pick<Equipment, "active" | "min_temp" | "max_temp">>) => {
      const { id, ...rest } = patch;
      const { error } = await supabase.from("equipment").update(rest).eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["equipment"] }),
    onError: () => toast.error("Não foi possível guardar"),
  });

  return (
    <section className="rounded-2xl border bg-card p-5 shadow-sm">
      <h3 className="mb-3 text-lg font-bold">Equipamentos</h3>
      <form
        className="mb-4 grid gap-3 sm:grid-cols-[2fr_1.5fr_1fr_1fr_auto] sm:items-end"
        onSubmit={(e) => {
          e.preventDefault();
          add.mutate();
        }}
      >
        <TextField label="Novo equipamento" value={name} onChange={setName} placeholder="ex.: Frigorífico lavandaria" />
        <TextField label="Local" value={location} onChange={setLocation} placeholder="ex.: Piso 1" />
        <TextField label="Mín. (°C)" value={minT} onChange={setMinT} inputMode="decimal" />
        <TextField label="Máx. (°C)" value={maxT} onChange={setMaxT} inputMode="decimal" />
        <Button type="submit" className="h-11" disabled={add.isPending}>
          <Plus className="!size-5" /> Adicionar
        </Button>
      </form>
      <ul className="divide-y">
        {equipment.map((e) => (
          <li key={e.id} className={cn("flex flex-wrap items-center gap-3 py-2", !e.active && "opacity-60")}>
            <div className="min-w-40 flex-1">
              <p className={cn("font-semibold", !e.active && "line-through")}>{e.name}</p>
              <p className="text-xs text-muted-foreground">{e.location ?? "—"}</p>
            </div>
            <label className="flex items-center gap-1 text-sm">
              Mín.
              <Input
                type="number"
                step="0.5"
                defaultValue={Number(e.min_temp)}
                className="h-10 w-20"
                onBlur={(ev) => {
                  const v = toNum(ev.target.value, NaN);
                  if (Number.isFinite(v) && v !== Number(e.min_temp)) update.mutate({ id: e.id, min_temp: v });
                }}
              />
            </label>
            <label className="flex items-center gap-1 text-sm">
              Máx.
              <Input
                type="number"
                step="0.5"
                defaultValue={Number(e.max_temp)}
                className="h-10 w-20"
                onBlur={(ev) => {
                  const v = toNum(ev.target.value, NaN);
                  if (Number.isFinite(v) && v !== Number(e.max_temp)) update.mutate({ id: e.id, max_temp: v });
                }}
              />
            </label>
            <Button type="button" variant="outline" size="sm" className="h-10" onClick={() => update.mutate({ id: e.id, active: !e.active })}>
              {e.active ? "Desativar" : "Reativar"}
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
