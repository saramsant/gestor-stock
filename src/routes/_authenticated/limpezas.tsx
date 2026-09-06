import { createFileRoute, getRouteApi, redirect } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import { toast } from "sonner";
import { Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AppShell } from "@/components/app/AppShell";
import { BigTile, StepHeader, SuccessScreen } from "@/components/app/exit-ui";
import { hasRole } from "@/lib/auth-client";
import { cleaningLogsQuery, cleaningTasksQuery, startOfTodayIso, zonesQuery, type Zone } from "@/lib/queries";
import { recordCleaning } from "@/lib/haccp.functions";
import { formatDateTime } from "@/lib/format";
import { FREQ_LABEL } from "@/lib/haccp";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/limpezas")({
  head: () => ({ meta: [{ title: "Registo de limpeza — Gestão de Stocks" }] }),
  beforeLoad: ({ context }) => {
    if (!hasRole(context.me, "auxiliar") && !hasRole(context.me, "cozinha") && !hasRole(context.me, "responsavel")) {
      throw redirect({ to: "/inicio" });
    }
  },
  component: CleaningChecklistPage,
});

const authRoute = getRouteApi("/_authenticated");

type Step = "zone" | "tasks" | "done";

function CleaningChecklistPage() {
  const { me } = authRoute.useRouteContext();
  const [step, setStep] = useState<Step>("zone");
  const [zone, setZone] = useState<Zone | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [savedCount, setSavedCount] = useState(0);

  const zones = useQuery(zonesQuery());
  const tasks = useQuery(cleaningTasksQuery());
  const todayLogs = useQuery(cleaningLogsQuery(startOfTodayIso()));
  const submit = useServerFn(recordCleaning);
  const queryClient = useQueryClient();

  const reset = useCallback(() => {
    setStep("zone");
    setZone(null);
    setSelected(new Set());
    setNote("");
  }, []);

  const zoneTasks = (tasks.data ?? []).filter((t) => !t.zone_id || t.zone_id === zone?.id);
  const doneToday = (todayLogs.data ?? []).filter((l) => l.zone_id === zone?.id);

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const confirm = async () => {
    if (!zone || selected.size === 0) return;
    setBusy(true);
    try {
      const { queued } = await submitOrQueue({
        kind: "cleaning",
        label: `Limpeza: ${zone.name} (${selected.size} tarefas)`,
        payload: { taskIds: [...selected], zoneId: zone.id, note: note.trim() || null },
      });
      if (queued) toast.info("Sem rede — o registo ficou guardado e será enviado automaticamente.");
      else await queryClient.invalidateQueries({ queryKey: ["cleaning"] });
      setSavedCount(selected.size);
      setStep("done");
    } catch (e) {
      console.error(e);
      toast.error("Não foi possível registar a limpeza. Tente novamente.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <AppShell me={me} title="Registo de limpeza" backTo="/inicio" tone="limpeza">
      {step === "zone" ? (
        <>
          <StepHeader step={1} total={2} title="Que zona limpou?" />
          {zones.isLoading ? (
            <p className="py-10 text-center text-muted-foreground">A carregar…</p>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2">
              {(zones.data ?? []).map((z) => {
                const n = (todayLogs.data ?? []).filter((l) => l.zone_id === z.id).length;
                return (
                  <BigTile
                    key={z.id}
                    title={z.name}
                    subtitle={n > 0 ? `${n} tarefa(s) registada(s) hoje` : "Sem registos hoje"}
                    badge={n > 0 ? "✓" : undefined}
                    tone="limpeza"
                    onClick={() => {
                      setZone(z);
                      setSelected(new Set());
                      setStep("tasks");
                    }}
                  />
                );
              })}
            </div>
          )}
        </>
      ) : null}

      {step === "tasks" && zone ? (
        <>
          <StepHeader step={2} total={2} title={zone.name} subtitle="Toque nas tarefas que fez e confirme." />
          <ul className="space-y-2">
            {zoneTasks.map((t) => {
              const done = doneToday.filter((l) => l.task_id === t.id);
              const last = done[0];
              const on = selected.has(t.id);
              return (
                <li key={t.id}>
                  <button
                    type="button"
                    onClick={() => toggle(t.id)}
                    className={cn(
                      "flex min-h-16 w-full items-center gap-3 rounded-2xl border bg-card p-3 text-left shadow-sm transition active:scale-[0.99]",
                      on && "border-primary ring-2 ring-primary",
                    )}
                    aria-pressed={on}
                  >
                    <span
                      className={cn(
                        "flex size-10 shrink-0 items-center justify-center rounded-xl border-2",
                        on ? "border-primary bg-primary text-primary-foreground" : "border-muted-foreground/40",
                      )}
                    >
                      {on ? <Check className="size-6" strokeWidth={3} /> : null}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block font-bold leading-tight">{t.name}</span>
                      <span className="block text-xs text-muted-foreground">
                        {FREQ_LABEL[t.frequency] ?? t.frequency}
                        {last ? ` · feito hoje às ${formatDateTime(last.created_at).slice(-5)} por ${last.staff?.name}` : ""}
                      </span>
                    </span>
                    {last ? <Check className="size-5 shrink-0 text-success" aria-label="Já feito hoje" /> : null}
                  </button>
                </li>
              );
            })}
          </ul>
          {zoneTasks.length === 0 ? (
            <p className="rounded-2xl border border-dashed px-5 py-8 text-center text-muted-foreground">Não há tarefas configuradas.</p>
          ) : null}
          <Input value={note} onChange={(e) => setNote(e.target.value)} className="mt-4 h-12" placeholder="Observação (opcional)" />
          <div className="mt-4 flex gap-3">
            <Button type="button" variant="outline" className="h-14 flex-1 rounded-2xl text-lg" onClick={() => setStep("zone")}>
              Voltar
            </Button>
            <Button type="button" className="h-14 flex-[2] rounded-2xl text-lg" onClick={confirm} disabled={selected.size === 0 || busy}>
              {busy ? "A guardar…" : `Registar ${selected.size > 0 ? `(${selected.size})` : ""}`}
            </Button>
          </div>
        </>
      ) : null}

      {step === "done" ? (
        <SuccessScreen
          title="Limpeza registada"
          detail={`${savedCount} tarefa(s) em ${zone?.name ?? ""} registadas em nome de ${me.staff.name}.`}
          onDone={reset}
          doneLabel="Registar outra zona"
        />
      ) : null}
    </AppShell>
  );
}
