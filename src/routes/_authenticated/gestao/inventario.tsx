import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { ClipboardList, Lock, Plus } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyState, NativeSelect, PageHeader, TextField, toNum } from "@/components/app/form";
import { Chip, SearchBox, WH_TONE, formatQty } from "@/components/app/exit-ui";
import { warehousesQuery } from "@/lib/queries";
import { closeInventoryCount, saveCountLine, startInventoryCount } from "@/lib/inventory.functions";
import { useStepUp } from "@/components/app/StepUpDialog";
import { downloadCsv, formatDate } from "@/lib/format";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/gestao/inventario")({
  head: () => ({ meta: [{ title: "Inventário — Gestão de Stocks" }] }),
  component: InventoryPage,
});

const countsQuery = {
  queryKey: ["inventory", "counts"],
  queryFn: async () => {
    const { data, error } = await supabase
      .from("inventory_counts")
      .select("id, warehouse_id, note, started_at, closed_at, staff:staff(name), warehouse:warehouses(name, code)")
      .order("started_at", { ascending: false })
      .limit(100);
    if (error) throw error;
    return data;
  },
};

const linesQuery = (countId: string) => ({
  queryKey: ["inventory", "lines", countId],
  queryFn: async () => {
    const { data, error } = await supabase
      .from("inventory_count_lines")
      .select("id, product_id, theoretical, counted, difference, product:products(name, stock_unit, category:categories(name))")
      .eq("count_id", countId);
    if (error) throw error;
    return (data ?? []).sort((a, b) => a.product.name.localeCompare(b.product.name, "pt"));
  },
});

function InventoryPage() {
  const queryClient = useQueryClient();
  const warehouses = useQuery(warehousesQuery);
  const counts = useQuery(countsQuery);
  const [openId, setOpenId] = useState<string | null>(null);
  const [startDialog, setStartDialog] = useState(false);
  const [startWh, setStartWh] = useState("");
  const [startNote, setStartNote] = useState("");

  const startFn = useServerFn(startInventoryCount);
  const start = useMutation({
    mutationFn: () => startFn({ data: { warehouseId: startWh, note: startNote } }),
    onSuccess: (r) => {
      queryClient.invalidateQueries({ queryKey: ["inventory"] });
      setStartDialog(false);
      setOpenId(r.countId);
      if (r.reused) toast.info("Já existia uma contagem aberta neste armazém — a continuar essa.");
      else toast.success("Contagem iniciada");
    },
    onError: (e: Error) => toast.error(e.message || "Erro ao iniciar"),
  });

  if (openId) return <CountScreen countId={openId} onBack={() => setOpenId(null)} />;

  return (
    <div>
      <PageHeader
        title="Inventário físico"
        description="Conte o stock real por armazém; ao fechar, o sistema acerta automaticamente as diferenças."
        actions={
          <Button
            className="h-11"
            onClick={() => {
              setStartWh(warehouses.data?.[0]?.id ?? "");
              setStartNote("");
              setStartDialog(true);
            }}
          >
            <Plus className="!size-5" /> Nova contagem
          </Button>
        }
      />

      {counts.data && counts.data.length === 0 ? <EmptyState>Ainda não há contagens de inventário.</EmptyState> : null}

      <div className="space-y-2">
        {(counts.data ?? []).map((c) => (
          <button
            key={c.id}
            onClick={() => setOpenId(c.id)}
            className="flex w-full items-center gap-3 rounded-2xl border bg-card p-4 text-left shadow-sm transition hover:bg-secondary/50"
          >
            <span className={cn("size-3 shrink-0 rounded-full", WH_TONE[c.warehouse.code as keyof typeof WH_TONE]?.bg)} />
            <div className="min-w-0 flex-1">
              <p className="font-bold">
                {c.warehouse.name} · {formatDate(c.started_at)}
              </p>
              <p className="text-sm text-muted-foreground">
                {c.staff?.name}
                {c.note ? ` · ${c.note}` : ""}
              </p>
            </div>
            <span className={cn("rounded-full px-3 py-1 text-xs font-bold", c.closed_at ? "bg-secondary text-muted-foreground" : "bg-primary text-primary-foreground")}>
              {c.closed_at ? "Fechada" : "Em curso"}
            </span>
          </button>
        ))}
      </div>

      <Dialog open={startDialog} onOpenChange={setStartDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Nova contagem de inventário</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <NativeSelect label="Armazém" value={startWh} onChange={setStartWh} options={(warehouses.data ?? []).map((w) => ({ value: w.id, label: w.name }))} />
            <TextField label="Nota (opcional)" value={startNote} onChange={setStartNote} placeholder="ex.: inventário mensal" />
            <p className="rounded-xl bg-secondary/60 px-3 py-2 text-sm">O stock teórico fica fixado neste momento. Enquanto a contagem estiver aberta, evite registar entradas e saídas nesse armazém.</p>
            <div className="flex justify-end gap-2">
              <Button variant="outline" className="h-11" onClick={() => setStartDialog(false)}>
                Cancelar
              </Button>
              <Button className="h-11" disabled={!startWh || start.isPending} onClick={() => start.mutate()}>
                {start.isPending ? "A preparar…" : "Iniciar"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function CountScreen({ countId, onBack }: { countId: string; onBack: () => void }) {
  const queryClient = useQueryClient();
  const counts = useQuery(countsQuery);
  const lines = useQuery(linesQuery(countId));
  const count = counts.data?.find((c) => c.id === countId);
  const closed = !!count?.closed_at;
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<"all" | "pending" | "diff">("all");
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [confirmClose, setConfirmClose] = useState(false);

  const saveFn = useServerFn(saveCountLine);
  const closeFn = useServerFn(closeInventoryCount);

  const save = useMutation({
    mutationFn: (v: { lineId: string; counted: number | null }) => saveFn({ data: v }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["inventory", "lines", countId] }),
    onError: (e: Error) => toast.error(e.message || "Erro ao guardar"),
  });

  const { confirmWithCode, stepUpDialog } = useStepUp();
  const close = useMutation({
    mutationFn: async () => {
      const stepUpId = await confirmWithCode("close_inventory");
      if (!stepUpId) throw new Error("cancelado");
      return closeFn({ data: { countId, stepUpId } });
    },
    onSuccess: (r) => {
      toast.success(`Inventário fechado: ${r.counted} produtos contados, ${r.adjusted} acertos de stock.`);
      queryClient.invalidateQueries({ queryKey: ["inventory"] });
      queryClient.invalidateQueries({ queryKey: ["products"] });
      queryClient.invalidateQueries({ queryKey: ["movements"] });
      setConfirmClose(false);
    },
    onError: (e: Error) => {
      if (e.message !== "cancelado") toast.error(e.message || "Erro ao fechar");
    },
  });

  const list = useMemo(() => {
    const s = q.trim().toLowerCase();
    return (lines.data ?? []).filter((l) => {
      if (s && !l.product.name.toLowerCase().includes(s)) return false;
      if (filter === "pending") return l.counted == null;
      if (filter === "diff") return l.counted != null && Number(l.difference) !== 0;
      return true;
    });
  }, [lines.data, q, filter]);

  const total = lines.data?.length ?? 0;
  const done = (lines.data ?? []).filter((l) => l.counted != null).length;
  const diffs = (lines.data ?? []).filter((l) => l.counted != null && Number(l.difference) !== 0).length;

  const commit = (lineId: string, raw: string, current: number | null) => {
    const trimmed = raw.trim();
    const value = trimmed === "" ? null : Math.max(0, toNum(trimmed, 0));
    if (value === current) return;
    save.mutate({ lineId, counted: value });
  };

  const exportCsv = () =>
    downloadCsv(
      `inventario-${count?.warehouse.name ?? ""}-${(count?.started_at ?? "").slice(0, 10)}.csv`,
      ["Produto", "Categoria", "Unidade", "Teórico", "Contado", "Diferença"],
      (lines.data ?? []).map((l) => [l.product.name, l.product.category?.name ?? "", l.product.stock_unit, l.theoretical, l.counted ?? "", l.difference ?? ""]),
    );

  return (
    <div>
      {stepUpDialog}
      <PageHeader
        title={`Contagem · ${count?.warehouse.name ?? ""}`}
        description={`${count ? formatDate(count.started_at) : ""}${closed ? " · Fechada" : ""} — ${done}/${total} contados, ${diffs} com diferença`}
        actions={
          <>
            <Button variant="outline" className="h-11" onClick={onBack}>
              Voltar
            </Button>
            <Button variant="outline" className="h-11" onClick={exportCsv}>
              Exportar CSV
            </Button>
            {!closed ? (
              <Button className="h-11" onClick={() => setConfirmClose(true)} disabled={done === 0}>
                <Lock className="!size-5" /> Fechar e acertar stock
              </Button>
            ) : null}
          </>
        }
      />

      {!closed ? (
        <p className="mb-3 text-sm text-muted-foreground">
          O teórico é o stock no início da contagem. A diferença já desconta as saídas e entradas registadas desde então, por isso pode
          continuar a dar saídas enquanto conta.
        </p>
      ) : null}
      <div className="mb-3 flex flex-wrap gap-2">
        <Chip active={filter === "all"} onClick={() => setFilter("all")}>
          Todos ({total})
        </Chip>
        <Chip active={filter === "pending"} onClick={() => setFilter("pending")}>
          Por contar ({total - done})
        </Chip>
        <Chip active={filter === "diff"} onClick={() => setFilter("diff")}>
          Com diferença ({diffs})
        </Chip>
      </div>
      <SearchBox value={q} onChange={setQ} placeholder="Procurar produto…" />

      <div className="overflow-x-auto rounded-2xl border bg-card shadow-sm">
        <table className="w-full text-sm">
          <thead className="bg-secondary/60 text-left text-xs uppercase tracking-wide text-muted-foreground">
            <tr>
              <th className="px-4 py-3">Produto</th>
              <th className="px-4 py-3 text-right">Teórico</th>
              <th className="px-4 py-3">Contado</th>
              <th className="px-4 py-3 text-right">Diferença</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {list.map((l) => {
              const diff = l.counted == null ? null : Number(l.difference);
              return (
                <tr key={l.id}>
                  <td className="px-4 py-2">
                    <p className="font-semibold">{l.product.name}</p>
                    <p className="text-xs text-muted-foreground">{l.product.category?.name ?? "Sem categoria"}</p>
                  </td>
                  <td className="px-4 py-2 text-right whitespace-nowrap">
                    {formatQty(Number(l.theoretical))} {l.product.stock_unit}
                  </td>
                  <td className="px-4 py-2">
                    <Input
                      type="text"
                      inputMode="decimal"
                      disabled={closed}
                      className="h-12 w-28 text-lg font-bold"
                      value={drafts[l.id] ?? (l.counted == null ? "" : String(l.counted))}
                      onChange={(e) => setDrafts((d) => ({ ...d, [l.id]: e.target.value }))}
                      onBlur={(e) => {
                        commit(l.id, e.target.value, l.counted == null ? null : Number(l.counted));
                        setDrafts((d) => {
                          const { [l.id]: _, ...rest } = d;
                          return rest;
                        });
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                      }}
                      placeholder="—"
                    />
                  </td>
                  <td className={cn("px-4 py-2 text-right font-bold whitespace-nowrap", diff == null ? "text-muted-foreground" : diff < 0 ? "text-destructive" : diff > 0 ? "text-accent" : "")}>
                    {diff == null ? "—" : `${diff > 0 ? "+" : ""}${formatQty(diff)}`}
                  </td>
                </tr>
              );
            })}
            {list.length === 0 ? (
              <tr>
                <td colSpan={4} className="px-4 py-10 text-center text-muted-foreground">
                  Nenhum produto.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>

      <Dialog open={confirmClose} onOpenChange={setConfirmClose}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Fechar inventário?</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 text-sm">
            <p>
              Foram contados <strong>{done}</strong> de {total} produtos. Há <strong>{diffs}</strong> com diferença; para cada um será criado um movimento de acerto (sobra ou quebra) e o stock passa a ser o valor contado.
            </p>
            {total - done > 0 ? (
              <p className="rounded-xl bg-accent/15 px-3 py-2">
                <ClipboardList className="mr-1 inline size-4" /> {total - done} produto(s) ficaram por contar — o stock desses não será alterado.
              </p>
            ) : null}
            <p>Esta ação não pode ser anulada.</p>
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" className="h-11" onClick={() => setConfirmClose(false)}>
                Cancelar
              </Button>
              <Button className="h-11" onClick={() => close.mutate()} disabled={close.isPending}>
                {close.isPending ? "A fechar…" : "Fechar e acertar"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
