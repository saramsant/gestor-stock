import { createFileRoute, getRouteApi } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { BarChart3, Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { NativeSelect, PageHeader, TextField } from "@/components/app/form";
import { formatQty } from "@/components/app/exit-ui";
import { downloadCsv, formatDate, formatDateTime, formatMoney } from "@/lib/format";
import {
  daysAgoIso,
  movementsQuery,
  productsQuery,
  residentsQuery,
  suppliersQuery,
  warehousesQuery,
  type MovementRow,
} from "@/lib/queries";
import { daysUntil } from "@/lib/haccp";
import { supabase } from "@/integrations/supabase/client";
import { cn } from "@/lib/utils";
import { lisbonDayEndExclusiveIso, lisbonDayStartIso, todayLisbon } from "@/lib/dates";

export const Route = createFileRoute("/_authenticated/gestao/relatorios")({
  head: () => ({ meta: [{ title: "Relatórios — Gestão de Stocks" }] }),
  component: ReportsPage,
});

const authRoute = getRouteApi("/_authenticated");

type ReportKey = "utentes" | "consumo" | "precos" | "validade" | "minimo";

const REPORTS: { key: ReportKey; label: string; desc: string }[] = [
  {
    key: "utentes",
    label: "Consumo por utente",
    desc: "Fraldas, cremes e consumíveis por utente (higiene)",
  },
  {
    key: "consumo",
    label: "Consumo por produto",
    desc: "Saídas por produto e destino (cozinha, zonas)",
  },
  {
    key: "precos",
    label: "Preços por fornecedor",
    desc: "Último preço, mínimo, máximo e evolução",
  },
  { key: "validade", label: "Validades (FEFO)", desc: "Lotes a expirar em breve ou já expirados" },
  { key: "minimo", label: "Stock abaixo do mínimo", desc: "Produtos que precisam de reposição" },
];

function defaultFrom() {
  return daysAgoIso(30).slice(0, 10);
}

function ReportsPage() {
  const { me } = authRoute.useRouteContext();
  const [report, setReport] = useState<ReportKey>("utentes");
  const [f, setF] = useState({
    warehouseId: "",
    supplierId: "",
    residentId: "",
    from: defaultFrom(),
    to: "",
  });

  const warehouses = useQuery(warehousesQuery);
  const suppliers = useQuery(suppliersQuery);
  const residents = useQuery(residentsQuery(true));
  const products = useQuery(productsQuery({ includeInactive: false }));

  const periodFilters = {
    ...(f.warehouseId ? { warehouseId: f.warehouseId } : {}),
    ...(f.residentId ? { residentId: f.residentId } : {}),
    ...(f.from ? { from: lisbonDayStartIso(f.from) } : {}),
    ...(f.to ? { to: lisbonDayEndExclusiveIso(f.to) } : {}),
    limit: 5000,
  };
  const movements = useQuery(movementsQuery(periodFilters));
  // M2: o que foi estornado (ex.: entradas de faturas anuladas) e os próprios estornos não contam.
  const rows = (movements.data ?? []).filter((m) => !m.reversed && !m.reverses_movement_id);

  const filteredBySupplier = f.supplierId
    ? rows.filter((m) => m.supplier_id === f.supplierId)
    : rows;

  const logResidentExport = async () => {
    await supabase
      .from("access_logs")
      .insert({ staff_id: me.staff.id, action: "export_report_residents", details: f as never });
  };

  const showPeriod = report !== "minimo";
  const showSupplier = report === "precos" || report === "validade";
  const showResident = report === "utentes";

  return (
    <div className="space-y-5">
      <PageHeader
        title="Relatórios"
        description="Consumos, preços, validades e stocks mínimos — com exportação para Excel (CSV)."
      />

      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
        {REPORTS.map((r) => (
          <button
            key={r.key}
            type="button"
            onClick={() => setReport(r.key)}
            className={cn(
              "touch-target rounded-2xl border p-3 text-left transition hover:border-foreground/30",
              report === r.key ? "border-primary bg-primary text-primary-foreground" : "bg-card",
            )}
          >
            <span className="block font-bold">{r.label}</span>
            <span
              className={cn(
                "block text-xs",
                report === r.key ? "text-primary-foreground/80" : "text-muted-foreground",
              )}
            >
              {r.desc}
            </span>
          </button>
        ))}
      </div>

      <div className="grid gap-3 rounded-2xl border bg-card p-4 shadow-sm sm:grid-cols-2 lg:grid-cols-5">
        <NativeSelect
          label="Armazém"
          value={f.warehouseId}
          onChange={(v) => setF({ ...f, warehouseId: v })}
          placeholder="Todos"
          options={(warehouses.data ?? []).map((w) => ({ value: w.id, label: w.name }))}
        />
        {showSupplier ? (
          <NativeSelect
            label="Fornecedor"
            value={f.supplierId}
            onChange={(v) => setF({ ...f, supplierId: v })}
            placeholder="Todos"
            options={(suppliers.data ?? []).map((s) => ({ value: s.id, label: s.name }))}
          />
        ) : null}
        {showResident ? (
          <NativeSelect
            label="Utente"
            value={f.residentId}
            onChange={(v) => setF({ ...f, residentId: v })}
            placeholder="Todos"
            options={(residents.data ?? []).map((r) => ({ value: r.id, label: r.name }))}
          />
        ) : null}
        {showPeriod ? (
          <>
            <TextField
              label="De"
              type="date"
              value={f.from}
              onChange={(v) => setF({ ...f, from: v })}
            />
            <TextField
              label="Até"
              type="date"
              value={f.to}
              onChange={(v) => setF({ ...f, to: v })}
            />
          </>
        ) : null}
      </div>

      {movements.isLoading && showPeriod ? (
        <p className="text-muted-foreground">A carregar…</p>
      ) : null}

      {report === "utentes" ? (
        <ResidentConsumption rows={rows} onExport={logResidentExport} />
      ) : null}
      {report === "consumo" ? <ProductConsumption rows={rows} /> : null}
      {report === "precos" ? <SupplierPrices rows={filteredBySupplier} /> : null}
      {report === "validade" ? <ExpiryReport rows={filteredBySupplier} /> : null}
      {report === "minimo" ? (
        <MinStock
          products={(products.data ?? []).filter(
            (p) => !f.warehouseId || p.warehouse_id === f.warehouseId,
          )}
        />
      ) : null}
    </div>
  );
}

/* ---------- helpers ---------- */

function groupBy<T>(items: T[], key: (t: T) => string) {
  const map = new Map<string, T[]>();
  for (const it of items) {
    const k = key(it);
    map.set(k, [...(map.get(k) ?? []), it]);
  }
  return map;
}

function Table({
  headers,
  children,
  empty,
}: {
  headers: string[];
  children: React.ReactNode;
  empty: boolean;
}) {
  return (
    <div className="overflow-x-auto rounded-2xl border bg-card shadow-sm">
      <table className="w-full text-sm">
        <thead className="bg-secondary/60 text-left text-xs uppercase tracking-wide text-muted-foreground">
          <tr>
            {headers.map((h) => (
              <th key={h} className="px-4 py-3">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y">
          {children}
          {empty ? (
            <tr>
              <td colSpan={headers.length} className="px-4 py-10 text-center text-muted-foreground">
                Sem dados para estes filtros.
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>
    </div>
  );
}

function ReportHeader({
  title,
  count,
  onExport,
  disabled,
}: {
  title: string;
  count: number;
  onExport: () => void;
  disabled: boolean;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="flex items-center gap-2 text-lg font-bold">
        <BarChart3 className="size-5 text-primary" /> {title}{" "}
        <span className="text-sm font-normal text-muted-foreground">({count})</span>
      </h2>
      <Button variant="outline" className="h-11 gap-2" onClick={onExport} disabled={disabled}>
        <Download className="size-5" /> Exportar CSV
      </Button>
    </div>
  );
}

const today = () => todayLisbon();

/** Custo de um movimento ao custo médio ponderado da altura (unit_cost, Fase R4). */
const movementCost = (m: MovementRow) => Math.abs(Number(m.quantity)) * Number(m.unit_cost ?? 0);

/* ---------- 1. Consumo por utente ---------- */

function ResidentConsumption({
  rows,
  onExport,
}: {
  rows: MovementRow[];
  onExport: () => Promise<void>;
}) {
  const data = useMemo(() => {
    const exits = rows.filter((m) => m.type === "saida" && m.resident_id);
    const byResident = groupBy(exits, (m) => m.resident_id!);
    return [...byResident.entries()]
      .map(([id, ms]) => {
        const byProduct = groupBy(ms, (m) => m.product_id);
        const products = [...byProduct.values()]
          .map((pm) => ({
            name: pm[0]!.product?.name ?? "—",
            unit: pm[0]!.product?.stock_unit ?? "",
            qty: pm.reduce((s, m) => s + Math.abs(Number(m.quantity)), 0),
            cost: pm.reduce((s, m) => s + movementCost(m), 0),
          }))
          .sort((a, b) => b.qty - a.qty);
        return {
          id,
          name: ms[0]!.resident?.name ?? "—",
          room: ms[0]!.resident?.room ?? null,
          total: ms.length,
          cost: products.reduce((s, p) => s + p.cost, 0),
          products,
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [rows]);

  const exportCsv = async () => {
    await onExport();
    downloadCsv(
      `consumo-utentes-${today()}.csv`,
      ["Utente", "Quarto", "Produto", "Quantidade", "Unidade", "Custo estimado"],
      data.flatMap((r) =>
        r.products.map((p) => [
          r.name,
          r.room,
          p.name,
          p.qty,
          p.unit,
          p.cost ? p.cost.toFixed(2) : "",
        ]),
      ),
    );
  };

  return (
    <section className="space-y-3">
      <ReportHeader
        title="Consumo por utente"
        count={data.length}
        onExport={exportCsv}
        disabled={data.length === 0}
      />
      <Table
        headers={["Utente", "Produtos consumidos", "Registos", "Custo estimado"]}
        empty={data.length === 0}
      >
        {data.map((r) => (
          <tr key={r.id} className="align-top">
            <td className="px-4 py-2.5 font-semibold">
              {r.name}
              {r.room ? (
                <span className="block text-xs font-normal text-muted-foreground">
                  Quarto {r.room}
                </span>
              ) : null}
            </td>
            <td className="px-4 py-2.5">
              <ul className="space-y-0.5">
                {r.products.map((p) => (
                  <li key={p.name}>
                    <span className="font-semibold">{formatQty(p.qty)}</span> {p.unit} · {p.name}
                  </li>
                ))}
              </ul>
            </td>
            <td className="px-4 py-2.5">{r.total}</td>
            <td className="whitespace-nowrap px-4 py-2.5">{r.cost ? formatMoney(r.cost) : "—"}</td>
          </tr>
        ))}
      </Table>
    </section>
  );
}

/* ---------- 2. Consumo por produto ---------- */

function ProductConsumption({ rows }: { rows: MovementRow[] }) {
  const data = useMemo(() => {
    const exits = rows.filter((m) => m.type === "saida");
    return [...groupBy(exits, (m) => m.product_id).values()]
      .map((ms) => {
        const dests = groupBy(ms, (m) =>
          m.resident_id ? "Utentes" : (m.zone?.name ?? "Cozinha / geral"),
        );
        return {
          id: ms[0]!.product_id,
          name: ms[0]!.product?.name ?? "—",
          warehouse: ms[0]!.warehouse?.name ?? "",
          unit: ms[0]!.product?.stock_unit ?? "",
          qty: ms.reduce((s, m) => s + Math.abs(Number(m.quantity)), 0),
          cost: ms.reduce((s, m) => s + movementCost(m), 0),
          count: ms.length,
          dests: [...dests.entries()].map(([d, dm]) => ({
            d,
            qty: dm.reduce((s, m) => s + Math.abs(Number(m.quantity)), 0),
          })),
        };
      })
      .sort((a, b) => b.qty - a.qty);
  }, [rows]);

  const exportCsv = () =>
    downloadCsv(
      `consumo-produtos-${today()}.csv`,
      ["Armazém", "Produto", "Quantidade", "Unidade", "Registos", "Destinos", "Custo estimado"],
      data.map((p) => [
        p.warehouse,
        p.name,
        p.qty,
        p.unit,
        p.count,
        p.dests.map((d) => `${d.d}: ${formatQty(d.qty)}`).join(" | "),
        p.cost ? p.cost.toFixed(2) : "",
      ]),
    );

  return (
    <section className="space-y-3">
      <ReportHeader
        title="Consumo por produto"
        count={data.length}
        onExport={exportCsv}
        disabled={data.length === 0}
      />
      <Table
        headers={["Produto", "Armazém", "Quantidade", "Destinos", "Custo estimado"]}
        empty={data.length === 0}
      >
        {data.map((p) => (
          <tr key={p.id} className="align-top">
            <td className="px-4 py-2.5 font-semibold">{p.name}</td>
            <td className="px-4 py-2.5 text-muted-foreground">{p.warehouse}</td>
            <td className="whitespace-nowrap px-4 py-2.5">
              <span className="font-bold">{formatQty(p.qty)}</span> {p.unit}
              <span className="block text-xs text-muted-foreground">{p.count} registos</span>
            </td>
            <td className="px-4 py-2.5 text-muted-foreground">
              {p.dests.map((d) => `${d.d}: ${formatQty(d.qty)}`).join(" · ")}
            </td>
            <td className="whitespace-nowrap px-4 py-2.5">{p.cost ? formatMoney(p.cost) : "—"}</td>
          </tr>
        ))}
      </Table>
    </section>
  );
}

/* ---------- 3. Preços por fornecedor ---------- */

function SupplierPrices({ rows }: { rows: MovementRow[] }) {
  const data = useMemo(() => {
    const entries = rows.filter(
      (m) => m.type === "entrada" && m.unit_price != null && Number(m.unit_price) > 0,
    );
    return [...groupBy(entries, (m) => `${m.supplier_id ?? "-"}|${m.product_id}`).values()]
      .map((ms) => {
        const sorted = [...ms].sort((a, b) => a.created_at.localeCompare(b.created_at));
        const prices = sorted.map((m) => Number(m.unit_price));
        const qtys = sorted.map((m) => Math.abs(Number(m.quantity)));
        const totalQty = qtys.reduce((s, q) => s + q, 0);
        const first = prices[0]!;
        const last = prices[prices.length - 1]!;
        return {
          key: `${ms[0]!.supplier_id}|${ms[0]!.product_id}`,
          supplier: ms[0]!.supplier?.name ?? "Sem fornecedor",
          product: ms[0]!.product?.name ?? "—",
          unit: ms[0]!.input_unit,
          last,
          lastAt: sorted[sorted.length - 1]!.created_at,
          min: Math.min(...prices),
          max: Math.max(...prices),
          // B22: média ponderada pela quantidade comprada.
          avg:
            totalQty > 0
              ? prices.reduce((s, p, i) => s + p * qtys[i]!, 0) / totalQty
              : prices.reduce((s, p) => s + p, 0) / prices.length,
          trend: prices.length > 1 ? ((last - first) / first) * 100 : 0,
          count: prices.length,
        };
      })
      .sort((a, b) => a.supplier.localeCompare(b.supplier) || a.product.localeCompare(b.product));
  }, [rows]);

  const exportCsv = () =>
    downloadCsv(
      `precos-fornecedores-${today()}.csv`,
      [
        "Fornecedor",
        "Produto",
        "Unidade",
        "Último preço",
        "Data",
        "Mínimo",
        "Máximo",
        "Média",
        "Variação %",
        "Compras",
      ],
      data.map((p) => [
        p.supplier,
        p.product,
        p.unit,
        p.last.toFixed(4),
        formatDate(p.lastAt),
        p.min.toFixed(4),
        p.max.toFixed(4),
        p.avg.toFixed(4),
        p.trend.toFixed(1),
        p.count,
      ]),
    );

  return (
    <section className="space-y-3">
      <ReportHeader
        title="Preços por fornecedor"
        count={data.length}
        onExport={exportCsv}
        disabled={data.length === 0}
      />
      <Table
        headers={[
          "Fornecedor",
          "Produto",
          "Último preço",
          "Mín. / Máx.",
          "Média",
          "Evolução",
          "Compras",
        ]}
        empty={data.length === 0}
      >
        {data.map((p) => (
          <tr key={p.key}>
            <td className="px-4 py-2.5 font-semibold">{p.supplier}</td>
            <td className="px-4 py-2.5">
              {p.product}
              <span className="block text-xs text-muted-foreground">por {p.unit}</span>
            </td>
            <td className="whitespace-nowrap px-4 py-2.5">
              <span className="font-bold">{formatMoney(p.last)}</span>
              <span className="block text-xs text-muted-foreground">{formatDate(p.lastAt)}</span>
            </td>
            <td className="whitespace-nowrap px-4 py-2.5 text-muted-foreground">
              {formatMoney(p.min)} / {formatMoney(p.max)}
            </td>
            <td className="whitespace-nowrap px-4 py-2.5">{formatMoney(p.avg)}</td>
            <td className="px-4 py-2.5">
              {p.count < 2 ? (
                <span className="text-muted-foreground">—</span>
              ) : (
                <Badge
                  className={cn(
                    p.trend > 0.5
                      ? "bg-destructive/15 text-destructive hover:bg-destructive/15"
                      : p.trend < -0.5
                        ? "bg-success/15 text-success hover:bg-success/15"
                        : "bg-secondary text-foreground hover:bg-secondary",
                  )}
                >
                  {p.trend > 0 ? "+" : ""}
                  {p.trend.toFixed(1)}%
                </Badge>
              )}
            </td>
            <td className="px-4 py-2.5">{p.count}</td>
          </tr>
        ))}
      </Table>
    </section>
  );
}

/* ---------- 4. Validades (FEFO) ---------- */

function ExpiryReport({ rows }: { rows: MovementRow[] }) {
  const [horizon, setHorizon] = useState("60");
  const data = useMemo(() => {
    const h = Number(horizon);
    return rows
      .filter((m) => m.type === "entrada" && m.expiry_date)
      .map((m) => ({ ...m, days: daysUntil(m.expiry_date!) ?? Number.POSITIVE_INFINITY }))
      .filter((m) => m.days <= h)
      .sort((a, b) => a.days - b.days);
  }, [rows, horizon]);

  const exportCsv = () =>
    downloadCsv(
      `validades-${today()}.csv`,
      [
        "Validade",
        "Dias",
        "Produto",
        "Lote",
        "Quantidade",
        "Unidade",
        "Fornecedor",
        "Entrada em",
        "Armazém",
      ],
      data.map((m) => [
        formatDate(m.expiry_date!),
        m.days,
        m.product?.name,
        m.lot,
        Number(m.input_quantity),
        m.input_unit,
        m.supplier?.name,
        formatDateTime(m.created_at),
        m.warehouse?.name,
      ]),
    );

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <ReportHeader
          title="Validades (FEFO)"
          count={data.length}
          onExport={exportCsv}
          disabled={data.length === 0}
        />
        <NativeSelect
          label="Horizonte"
          value={horizon}
          onChange={setHorizon}
          options={[
            { value: "0", label: "Já expirados" },
            { value: "15", label: "Próximos 15 dias" },
            { value: "30", label: "Próximos 30 dias" },
            { value: "60", label: "Próximos 60 dias" },
            { value: "180", label: "Próximos 6 meses" },
          ]}
          className="min-w-44"
        />
      </div>
      <p className="text-sm text-muted-foreground">
        Baseado nas entradas registadas com data de validade no período escolhido. Consuma primeiro
        o que expira primeiro.
      </p>
      <Table
        headers={["Validade", "Produto", "Lote", "Quantidade entrada", "Fornecedor", "Entrada em"]}
        empty={data.length === 0}
      >
        {data.map((m) => (
          <tr
            key={m.id}
            className={cn(
              m.days < 0 && "bg-destructive/5",
              m.days >= 0 && m.days < 15 && "bg-accent/5",
            )}
          >
            <td className="whitespace-nowrap px-4 py-2.5">
              <span
                className={cn(
                  "font-bold",
                  m.days < 0 && "text-destructive",
                  m.days >= 0 && m.days < 15 && "text-accent",
                )}
              >
                {formatDate(m.expiry_date!)}
              </span>
              <span className="block text-xs text-muted-foreground">
                {m.days < 0
                  ? `Expirou há ${-m.days} dia(s)`
                  : m.days === 0
                    ? "Expira hoje"
                    : `Faltam ${m.days} dia(s)`}
              </span>
            </td>
            <td className="px-4 py-2.5 font-semibold">{m.product?.name}</td>
            <td className="px-4 py-2.5 text-muted-foreground">{m.lot ?? "—"}</td>
            <td className="whitespace-nowrap px-4 py-2.5">
              {formatQty(Number(m.input_quantity))} {m.input_unit}
            </td>
            <td className="px-4 py-2.5 text-muted-foreground">{m.supplier?.name ?? "—"}</td>
            <td className="whitespace-nowrap px-4 py-2.5 text-muted-foreground">
              {formatDateTime(m.created_at)}
            </td>
          </tr>
        ))}
      </Table>
    </section>
  );
}

/* ---------- 5. Stock abaixo do mínimo ---------- */

function MinStock({
  products,
}: {
  products: {
    id: string;
    name: string;
    stock: number;
    min_stock: number;
    stock_unit: string;
    last_price: number | null;
    warehouse: { name: string };
    category: { name: string } | null;
  }[];
}) {
  const data = useMemo(
    () =>
      products
        .filter((p) => Number(p.min_stock) > 0 && p.stock < Number(p.min_stock))
        .map((p) => ({ ...p, missing: Number(p.min_stock) - p.stock }))
        .sort((a, b) => a.stock / Number(a.min_stock) - b.stock / Number(b.min_stock)),
    [products],
  );

  const exportCsv = () =>
    downloadCsv(
      `stock-minimo-${today()}.csv`,
      [
        "Armazém",
        "Categoria",
        "Produto",
        "Stock atual",
        "Mínimo",
        "Em falta",
        "Unidade",
        "Último preço",
        "Custo estimado reposição",
      ],
      data.map((p) => [
        p.warehouse.name,
        p.category?.name,
        p.name,
        p.stock,
        Number(p.min_stock),
        p.missing,
        p.stock_unit,
        p.last_price ?? "",
        p.last_price ? (p.missing * Number(p.last_price)).toFixed(2) : "",
      ]),
    );

  return (
    <section className="space-y-3">
      <ReportHeader
        title="Stock abaixo do mínimo"
        count={data.length}
        onExport={exportCsv}
        disabled={data.length === 0}
      />
      <Table
        headers={["Produto", "Armazém", "Stock atual", "Mínimo", "Em falta", "Custo estimado"]}
        empty={data.length === 0}
      >
        {data.map((p) => (
          <tr key={p.id} className={cn(p.stock <= 0 && "bg-destructive/5")}>
            <td className="px-4 py-2.5 font-semibold">
              {p.name}
              {p.category ? (
                <span className="block text-xs font-normal text-muted-foreground">
                  {p.category.name}
                </span>
              ) : null}
            </td>
            <td className="px-4 py-2.5 text-muted-foreground">{p.warehouse.name}</td>
            <td
              className={cn(
                "whitespace-nowrap px-4 py-2.5 font-bold",
                p.stock <= 0 ? "text-destructive" : "text-accent",
              )}
            >
              {formatQty(p.stock)} {p.stock_unit}
            </td>
            <td className="whitespace-nowrap px-4 py-2.5">{formatQty(Number(p.min_stock))}</td>
            <td className="whitespace-nowrap px-4 py-2.5 font-semibold">{formatQty(p.missing)}</td>
            <td className="whitespace-nowrap px-4 py-2.5 text-muted-foreground">
              {p.last_price ? formatMoney(p.missing * Number(p.last_price)) : "—"}
            </td>
          </tr>
        ))}
      </Table>
    </section>
  );
}
