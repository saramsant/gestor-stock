import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, ArrowRight, Package, ShieldAlert } from "lucide-react";
import { movementsQuery, productsQuery, warehousesQuery } from "@/lib/queries";
import { formatQty, WH_TONE } from "@/components/app/exit-ui";
import { cn } from "@/lib/utils";
import { formatDateTime, movementLabel } from "@/lib/format";
import { supabase } from "@/integrations/supabase/client";

/** A partir de quantos PINs errados numa hora o Painel avisa o responsável. */
const LOGIN_FAILURES_ALERT = 30;

export const Route = createFileRoute("/_authenticated/gestao/")({
  head: () => ({ meta: [{ title: "Painel — Gestão de Stocks" }] }),
  component: Dashboard,
});

function Dashboard() {
  const products = useQuery(productsQuery());
  const warehouses = useQuery(warehousesQuery);
  const recent = useQuery(movementsQuery({ limit: 10 }));
  const loginFailures = useQuery({
    queryKey: ["login-failures"],
    refetchInterval: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("login_failures_recent", { _minutes: 60 });
      if (error) throw error;
      return data?.[0] ?? null;
    },
  });
  const failures = loginFailures.data;

  const all = products.data ?? [];
  /** Abaixo do mínimo — a mesma regra do relatório (B6): só produtos com mínimo definido. */
  const isLow = (p: { stock: number; min_stock: number }) =>
    Number(p.min_stock) > 0 && p.stock < Number(p.min_stock);
  const low = all.filter(isLow);

  return (
    <div className="space-y-6">
      {failures && Number(failures.failures) >= LOGIN_FAILURES_ALERT ? (
        <div
          role="alert"
          className="flex items-start gap-3 rounded-2xl border border-destructive/40 bg-destructive/10 p-4 text-sm"
        >
          <ShieldAlert className="mt-0.5 size-5 shrink-0 text-destructive" />
          <p>
            <strong>Muitas tentativas de PIN erradas:</strong> {Number(failures.failures)} na última
            hora, de {Number(failures.networks)}{" "}
            {Number(failures.networks) === 1 ? "rede" : "redes"} e {Number(failures.devices)}{" "}
            {Number(failures.devices) === 1 ? "aparelho" : "aparelhos"}. Pode ser alguém a tentar
            adivinhar PINs. Cada rede é bloqueada automaticamente ao fim de 20 tentativas erradas;
            se não reconhece estas tentativas, gere códigos provisórios novos em Funcionários.
          </p>
        </div>
      ) : null}
      <div className="grid gap-3 sm:grid-cols-3">
        {(warehouses.data ?? []).map((w) => {
          const items = all.filter((p) => p.warehouse_id === w.id);
          const lowCount = items.filter(isLow).length;
          const t = WH_TONE[w.code];
          return (
            <div key={w.id} className={cn("rounded-2xl border p-4", t?.soft)}>
              <p className={cn("text-sm font-bold uppercase tracking-wide", t?.text)}>{w.name}</p>
              <p className="mt-1 text-3xl font-bold">{items.length}</p>
              <p className="text-sm text-muted-foreground">
                produtos ·{" "}
                <strong className={lowCount ? "text-destructive" : ""}>{lowCount}</strong> abaixo do
                mínimo
              </p>
            </div>
          );
        })}
      </div>

      <section className="rounded-2xl border bg-card shadow-sm">
        <header className="flex items-center justify-between border-b px-5 py-3">
          <h2 className="flex items-center gap-2 text-lg font-bold">
            <AlertTriangle className="size-5 text-accent" /> Stock abaixo do mínimo
          </h2>
          <Link
            to="/gestao/entrada"
            className="flex items-center gap-1 text-sm font-semibold text-primary"
          >
            Dar entrada <ArrowRight className="size-4" />
          </Link>
        </header>
        {low.length === 0 ? (
          <p className="px-5 py-8 text-center text-muted-foreground">
            Tudo em ordem — nenhum produto abaixo do stock mínimo.
          </p>
        ) : (
          <ul className="divide-y">
            {low.map((p) => {
              const suggest = Math.max(0, Number(p.min_stock) * 2 - p.stock);
              const purchaseUnits = Math.ceil(suggest / (Number(p.purchase_to_stock) || 1));
              return (
                <li key={p.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3">
                  <span className={cn("size-2.5 rounded-full", WH_TONE[p.warehouse.code]?.bg)} />
                  <span className="min-w-0 flex-1 font-semibold">{p.name}</span>
                  <span className="text-sm text-muted-foreground">
                    {formatQty(p.stock)} / mín. {formatQty(Number(p.min_stock))} {p.stock_unit}
                  </span>
                  <span className="rounded-full bg-secondary px-2.5 py-0.5 text-sm font-semibold">
                    Repor ≈ {purchaseUnits} {p.purchase_unit}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="rounded-2xl border bg-card shadow-sm">
        <header className="flex items-center justify-between border-b px-5 py-3">
          <h2 className="flex items-center gap-2 text-lg font-bold">
            <Package className="size-5" /> Últimos movimentos
          </h2>
          <Link
            to="/gestao/movimentos"
            className="flex items-center gap-1 text-sm font-semibold text-primary"
          >
            Ver todos <ArrowRight className="size-4" />
          </Link>
        </header>
        {(recent.data ?? []).length === 0 ? (
          <p className="px-5 py-8 text-center text-muted-foreground">
            Ainda não há movimentos registados.
          </p>
        ) : (
          <ul className="divide-y">
            {(recent.data ?? []).map((m) => (
              <li
                key={m.id}
                className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3 text-sm"
              >
                <span className="w-32 text-muted-foreground">{formatDateTime(m.created_at)}</span>
                <span
                  className={cn(
                    "rounded-full px-2 py-0.5 text-xs font-bold uppercase",
                    m.type === "entrada"
                      ? "bg-success/15 text-success"
                      : m.type === "saida"
                        ? "bg-accent/15 text-accent"
                        : "bg-secondary",
                  )}
                >
                  {movementLabel(m.type)}
                </span>
                <span className="min-w-0 flex-1 font-semibold">{m.product?.name}</span>
                <span>
                  {formatQty(Math.abs(Number(m.input_quantity)))} {m.input_unit}
                </span>
                <span className="text-muted-foreground">{m.staff?.name}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
