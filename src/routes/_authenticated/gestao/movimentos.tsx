import { createFileRoute, getRouteApi } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { NativeSelect, PageHeader, TextField } from "@/components/app/form";
import { formatQty } from "@/components/app/exit-ui";
import {
  movementsQuery,
  productsQuery,
  residentsQuery,
  staffQuery,
  warehousesQuery,
  type MovementFilters,
} from "@/lib/queries";
import { downloadCsv, formatDateTime, movementLabel } from "@/lib/format";
import { cn } from "@/lib/utils";
import { supabase } from "@/integrations/supabase/client";

import { lisbonDayEndExclusiveIso, lisbonDayStartIso } from "@/lib/dates";
export const Route = createFileRoute("/_authenticated/gestao/movimentos")({
  head: () => ({ meta: [{ title: "Movimentos — Gestão de Stocks" }] }),
  component: MovementsPage,
});

const authRoute = getRouteApi("/_authenticated");

function MovementsPage() {
  const { me } = authRoute.useRouteContext();
  const [f, setF] = useState<{
    warehouseId: string;
    productId: string;
    staffId: string;
    residentId: string;
    type: string;
    from: string;
    to: string;
  }>({
    warehouseId: "",
    productId: "",
    staffId: "",
    residentId: "",
    type: "",
    from: "",
    to: "",
  });

  const filters: MovementFilters = {
    ...(f.warehouseId ? { warehouseId: f.warehouseId } : {}),
    ...(f.productId ? { productId: f.productId } : {}),
    ...(f.staffId ? { staffId: f.staffId } : {}),
    ...(f.residentId ? { residentId: f.residentId } : {}),
    ...(f.type ? { type: f.type as NonNullable<MovementFilters["type"]> } : {}),
    ...(f.from ? { from: lisbonDayStartIso(f.from) } : {}),
    ...(f.to ? { to: lisbonDayEndExclusiveIso(f.to) } : {}),
    limit: 500,
  };

  const movements = useQuery(movementsQuery(filters));
  const warehouses = useQuery(warehousesQuery);
  const products = useQuery(productsQuery({ includeInactive: true }));
  const staff = useQuery(staffQuery);
  const residents = useQuery(residentsQuery(true));

  const exportCsv = async () => {
    const rows = movements.data ?? [];
    if (f.residentId || rows.some((m) => m.resident_id)) {
      await supabase.from("access_logs").insert({
        staff_id: me.staff.id,
        action: "export_movements_with_residents",
        details: filters as never,
      });
    }
    downloadCsv(
      "movimentos.csv",
      [
        "Data/hora",
        "Tipo",
        "Armazém",
        "Produto",
        "Quantidade (registada)",
        "Unidade",
        "Quantidade (stock)",
        "Unidade stock",
        "Funcionário",
        "Utente",
        "Quarto",
        "Zona",
        "Fornecedor",
        "Preço unit.",
        "Custo unit. (médio)",
        "Estornado",
        "Observação",
      ],
      rows.map((m) => [
        formatDateTime(m.created_at),
        movementLabel(m.type),
        m.warehouse?.name ?? "",
        m.product?.name ?? "",
        Number(m.input_quantity),
        m.input_unit,
        Number(m.quantity),
        m.product?.stock_unit ?? "",
        m.staff?.name ?? "",
        m.resident?.name ?? "",
        m.resident?.room ?? "",
        m.zone?.name ?? "",
        m.supplier?.name ?? "",
        m.unit_price ?? "",
        m.unit_cost ?? "",
        m.reversed ? "Sim" : "",
        m.note ?? "",
      ]),
    );
  };

  return (
    <div>
      <PageHeader
        title="Movimentos"
        description="Histórico completo de entradas e saídas."
        actions={
          <Button
            variant="outline"
            className="h-11"
            onClick={exportCsv}
            disabled={!movements.data?.length}
          >
            Exportar CSV
          </Button>
        }
      />
      <div className="mb-4 grid gap-3 rounded-2xl border bg-card p-4 shadow-sm sm:grid-cols-2 lg:grid-cols-4">
        <NativeSelect
          label="Armazém"
          value={f.warehouseId}
          onChange={(v) => setF({ ...f, warehouseId: v })}
          placeholder="Todos"
          options={(warehouses.data ?? []).map((w) => ({ value: w.id, label: w.name }))}
        />
        <NativeSelect
          label="Produto"
          value={f.productId}
          onChange={(v) => setF({ ...f, productId: v })}
          placeholder="Todos"
          options={(products.data ?? []).map((p) => ({ value: p.id, label: p.name }))}
        />
        <NativeSelect
          label="Funcionário"
          value={f.staffId}
          onChange={(v) => setF({ ...f, staffId: v })}
          placeholder="Todos"
          options={(staff.data ?? []).map((s) => ({ value: s.id, label: s.name }))}
        />
        <NativeSelect
          label="Utente"
          value={f.residentId}
          onChange={(v) => setF({ ...f, residentId: v })}
          placeholder="Todos"
          options={(residents.data ?? []).map((r) => ({ value: r.id, label: r.name }))}
        />
        <NativeSelect
          label="Tipo"
          value={f.type}
          onChange={(v) => setF({ ...f, type: v })}
          placeholder="Todos"
          options={[
            { value: "entrada", label: "Entrada" },
            { value: "saida", label: "Saída" },
            { value: "ajuste", label: "Ajuste" },
          ]}
        />
        <TextField
          label="De"
          type="date"
          value={f.from}
          onChange={(v) => setF({ ...f, from: v })}
        />
        <TextField label="Até" type="date" value={f.to} onChange={(v) => setF({ ...f, to: v })} />
      </div>

      <div className="overflow-x-auto rounded-2xl border bg-card shadow-sm">
        <table className="w-full text-sm">
          <thead className="bg-secondary/60 text-left text-xs uppercase tracking-wide text-muted-foreground">
            <tr>
              <th className="px-4 py-3">Data</th>
              <th className="px-4 py-3">Tipo</th>
              <th className="px-4 py-3">Produto</th>
              <th className="px-4 py-3">Quantidade</th>
              <th className="px-4 py-3">Quem</th>
              <th className="px-4 py-3">Utente / Zona / Fornecedor</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {(movements.data ?? []).map((m) => (
              <tr key={m.id}>
                <td className="whitespace-nowrap px-4 py-2.5 text-muted-foreground">
                  {formatDateTime(m.created_at)}
                </td>
                <td className="px-4 py-2.5">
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
                  {m.reversed ? (
                    <span className="mt-1 block w-fit rounded-full bg-secondary px-2 py-0.5 text-xs font-bold text-muted-foreground">
                      Estornado
                    </span>
                  ) : null}
                </td>
                <td className="px-4 py-2.5 font-semibold">{m.product?.name}</td>
                <td className="whitespace-nowrap px-4 py-2.5">
                  {formatQty(Number(m.input_quantity))} {m.input_unit}
                  <span className="block text-xs text-muted-foreground">
                    {Number(m.quantity) > 0 ? "+" : ""}
                    {formatQty(Number(m.quantity))} {m.product?.stock_unit}
                  </span>
                </td>
                <td className="px-4 py-2.5">{m.staff?.name}</td>
                <td className="px-4 py-2.5 text-muted-foreground">
                  {m.resident
                    ? `${m.resident.name}${m.resident.room ? ` (Q. ${m.resident.room})` : ""}`
                    : (m.zone?.name ?? m.supplier?.name ?? "—")}
                  {m.note ? <span className="block text-xs italic">{m.note}</span> : null}
                </td>
              </tr>
            ))}
            {movements.data?.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-10 text-center text-muted-foreground">
                  Sem movimentos para estes filtros.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </div>
  );
}
