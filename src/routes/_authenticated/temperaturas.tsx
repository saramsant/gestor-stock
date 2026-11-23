import { createFileRoute, getRouteApi, redirect } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, Check, Minus, Plus, Thermometer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AppShell } from "@/components/app/AppShell";
import { hasRole } from "@/lib/auth-client";
import {
  equipmentQuery,
  startOfTodayIso,
  temperaturesQuery,
  type Equipment,
  type TemperatureRow,
} from "@/lib/queries";
import { submitOrQueue } from "@/lib/offline";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/temperaturas")({
  head: () => ({ meta: [{ title: "Temperaturas — Gestão de Stocks" }] }),
  beforeLoad: ({ context }) => {
    if (!hasRole(context.me, "cozinha") && !hasRole(context.me, "responsavel")) {
      throw redirect({ to: "/inicio" });
    }
  },
  component: TemperaturesPage,
});

const authRoute = getRouteApi("/_authenticated");

function TemperaturesPage() {
  const { me } = authRoute.useRouteContext();
  const equipment = useQuery(equipmentQuery());
  const today = useQuery(temperaturesQuery(startOfTodayIso()));
  const [open, setOpen] = useState<string | null>(null);

  const list = equipment.data ?? [];
  const readings = today.data ?? [];
  const doneCount = list.filter((e) => readings.some((r) => r.equipment_id === e.id)).length;

  return (
    <AppShell me={me} title="Temperaturas" backTo="/inicio" tone="alimentar">
      <div className="mb-5">
        <h2 className="text-2xl font-bold">Registo de temperaturas</h2>
        <p className="text-muted-foreground">
          Hoje: <strong>{doneCount}</strong> de <strong>{list.length}</strong> equipamentos
          verificados.
        </p>
      </div>

      {equipment.isLoading ? (
        <p className="py-10 text-center text-muted-foreground">A carregar…</p>
      ) : list.length === 0 ? (
        <p className="rounded-2xl border border-dashed px-5 py-10 text-center text-muted-foreground">
          Não há equipamentos configurados. Peça ao responsável para os adicionar em Gestão.
        </p>
      ) : (
        <ul className="space-y-3">
          {list.map((e) => (
            <EquipmentCard
              key={e.id}
              equipment={e}
              readings={readings.filter((r) => r.equipment_id === e.id)}
              open={open === e.id}
              onToggle={() => setOpen(open === e.id ? null : e.id)}
              onSaved={() => setOpen(null)}
              staffId={me.staff.id}
            />
          ))}
        </ul>
      )}
    </AppShell>
  );
}

function EquipmentCard({
  equipment,
  readings,
  open,
  onToggle,
  onSaved,
  staffId,
}: {
  staffId: string;
  equipment: Equipment;
  readings: TemperatureRow[];
  open: boolean;
  onToggle: () => void;
  onSaved: () => void;
}) {
  const last = readings[0];
  const min = Number(equipment.min_temp);
  const max = Number(equipment.max_temp);
  const [value, setValue] = useState<string>(() => String((min + max) / 2));
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const queryClient = useQueryClient();

  const num = Number(value.replace(",", "."));
  const valid = value.trim() !== "" && Number.isFinite(num);
  const outOfRange = valid && (num < min || num > max);

  const bump = (d: number) =>
    setValue(String(Math.round(((valid ? num : (min + max) / 2) + d) * 10) / 10));

  const submit = async () => {
    if (!valid) return;
    setBusy(true);
    try {
      const { queued, result } = await submitOrQueue<{ inRange: boolean }>({
        staffId,
        kind: "temperature",
        label: `Temperatura: ${equipment.name} ${num}°C`,
        payload: { equipmentId: equipment.id, temperature: num, note: note.trim() || null },
      });
      if (queued) {
        // B10: ainda não foi registado no servidor — não dizer que a NC já existe.
        toast.info(
          outOfRange
            ? `Sem rede — ${num}°C fora dos limites ficou guardado e será enviado; a não conformidade é registada nessa altura. Avise o responsável.`
            : "Sem rede — a temperatura ficou guardada e será enviada automaticamente.",
          { duration: 8000 },
        );
      } else {
        await queryClient.invalidateQueries({ queryKey: ["temperatures"] });
        await queryClient.invalidateQueries({ queryKey: ["haccp"] });
        // B10: a mensagem segue a resposta do servidor (limites atuais do equipamento).
        if (result?.inRange ?? !outOfRange) toast.success(`${equipment.name}: ${num}°C registado`);
        else
          toast.warning(
            `${equipment.name}: ${num}°C fora dos limites. Não conformidade registada — avise o responsável.`,
            { duration: 8000 },
          );
      }
      setNote("");
      onSaved();
    } catch (e) {
      console.error(e);
      toast.error("Não foi possível registar a temperatura. Tente novamente.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <li
      className={cn(
        "rounded-2xl border bg-card shadow-sm",
        last && !last.in_range && "border-destructive/50",
      )}
    >
      <button
        type="button"
        onClick={onToggle}
        className="flex w-full items-center gap-4 p-4 text-left"
      >
        <span
          className={cn(
            "flex size-14 shrink-0 items-center justify-center rounded-2xl",
            !last
              ? "bg-secondary text-muted-foreground"
              : last.in_range
                ? "bg-success text-success-foreground"
                : "bg-destructive text-destructive-foreground",
          )}
        >
          {!last ? (
            <Thermometer className="size-7" />
          ) : last.in_range ? (
            <Check className="size-7" strokeWidth={3} />
          ) : (
            <AlertTriangle className="size-7" />
          )}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-lg font-bold leading-tight">{equipment.name}</span>
          <span className="block text-sm text-muted-foreground">
            {equipment.location ? `${equipment.location} · ` : ""}Limites {min}°C a {max}°C
          </span>
          <span className="block text-sm">
            {last ? (
              <>
                Última leitura:{" "}
                <strong className={cn(!last.in_range && "text-destructive")}>
                  {Number(last.temperature)}°C
                </strong>{" "}
                <span className="text-muted-foreground">
                  às {formatDateTime(last.created_at).slice(-5)} por {last.staff?.name}
                </span>
              </>
            ) : (
              <span className="text-muted-foreground">Ainda sem leitura hoje</span>
            )}
          </span>
        </span>
        <span className="rounded-xl bg-primary px-4 py-3 text-sm font-bold text-primary-foreground">
          Registar
        </span>
      </button>

      {open ? (
        <div className="space-y-3 border-t px-4 pb-4 pt-3">
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              className="size-14 shrink-0 rounded-2xl"
              onClick={() => bump(-0.5)}
              aria-label="Menos 0,5"
            >
              <Minus className="!size-6" />
            </Button>
            <div className="relative flex-1">
              <Input
                value={value}
                onChange={(e) => setValue(e.target.value)}
                inputMode="decimal"
                className={cn(
                  "h-14 rounded-2xl text-center text-3xl font-bold",
                  outOfRange && "border-destructive text-destructive",
                )}
                aria-label="Temperatura em graus"
                autoFocus
              />
              <span className="pointer-events-none absolute right-4 top-1/2 -translate-y-1/2 text-xl text-muted-foreground">
                °C
              </span>
            </div>
            <Button
              type="button"
              variant="outline"
              className="size-14 shrink-0 rounded-2xl"
              onClick={() => bump(0.5)}
              aria-label="Mais 0,5"
            >
              <Plus className="!size-6" />
            </Button>
          </div>
          {outOfRange ? (
            <div className="flex items-start gap-2 rounded-xl border border-destructive/40 bg-destructive/5 p-3 text-sm">
              <AlertTriangle className="mt-0.5 size-5 shrink-0 text-destructive" />
              <p>
                <strong>Fora dos limites.</strong> Será registada uma não conformidade. Indique o
                que fez (ex.: verificou a porta, chamou o técnico).
              </p>
            </div>
          ) : null}
          <Input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            className="h-12"
            placeholder={outOfRange ? "Ação tomada (recomendado)" : "Observação (opcional)"}
          />
          <Button
            type="button"
            className="h-14 w-full rounded-2xl text-lg"
            onClick={submit}
            disabled={!valid || busy}
          >
            {busy ? "A guardar…" : "Guardar temperatura"}
          </Button>
        </div>
      ) : null}
    </li>
  );
}
