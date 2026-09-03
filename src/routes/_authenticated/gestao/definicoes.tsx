import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, PageHeader } from "@/components/app/form";
import { categoriesQuery, warehousesQuery, zonesQuery } from "@/lib/queries";
import { IDLE_TIMEOUT_MS } from "@/lib/auth-client";
import { cn } from "@/lib/utils";
import { WH_TONE } from "@/components/app/exit-ui";

export const Route = createFileRoute("/_authenticated/gestao/definicoes")({
  head: () => ({ meta: [{ title: "Definições — Gestão de Stocks" }] }),
  component: SettingsPage,
});

function SettingsPage() {
  const warehouses = useQuery(warehousesQuery);
  const categories = useQuery(categoriesQuery);
  const zones = useQuery(zonesQuery(true));
  const queryClient = useQueryClient();

  const [catName, setCatName] = useState("");
  const [catWh, setCatWh] = useState("");
  const [zoneName, setZoneName] = useState("");

  const addCategory = useMutation({
    mutationFn: async () => {
      const wh = catWh || warehouses.data?.[0]?.id;
      if (!catName.trim() || !wh) throw new Error("Indique o nome e o armazém");
      const { error } = await supabase.from("categories").insert({ name: catName.trim(), warehouse_id: wh });
      if (error) throw error;
    },
    onSuccess: () => {
      setCatName("");
      queryClient.invalidateQueries({ queryKey: ["categories"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const deleteCategory = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from("categories").delete().eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["categories"] }),
    onError: () => toast.error("Não foi possível remover a categoria"),
  });

  const addZone = useMutation({
    mutationFn: async () => {
      if (!zoneName.trim()) throw new Error("Indique o nome da zona");
      const { error } = await supabase.from("zones").insert({ name: zoneName.trim() });
      if (error) throw error;
    },
    onSuccess: () => {
      setZoneName("");
      queryClient.invalidateQueries({ queryKey: ["zones"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const toggleZone = useMutation({
    mutationFn: async ({ id, active }: { id: string; active: boolean }) => {
      const { error } = await supabase.from("zones").update({ active }).eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["zones"] }),
  });

  return (
    <div className="space-y-8">
      <PageHeader title="Definições" description="Categorias de produtos, zonas do edifício e informações gerais." />

      <section className="rounded-2xl border bg-card p-5 shadow-sm">
        <h3 className="mb-3 text-lg font-bold">Categorias</h3>
        <form
          className="mb-4 flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            addCategory.mutate();
          }}
        >
          <div className="min-w-48 flex-1 space-y-1.5">
            <label className="text-sm font-semibold">Nova categoria</label>
            <Input value={catName} onChange={(e) => setCatName(e.target.value)} className="h-11" placeholder="ex.: Congelados" />
          </div>
          <NativeSelect
            label="Armazém"
            value={catWh || warehouses.data?.[0]?.id || ""}
            onChange={setCatWh}
            options={(warehouses.data ?? []).map((w) => ({ value: w.id, label: w.name }))}
            className="min-w-48"
          />
          <Button type="submit" className="h-11" disabled={addCategory.isPending}>
            <Plus className="!size-5" /> Adicionar
          </Button>
        </form>
        <div className="grid gap-4 sm:grid-cols-3">
          {(warehouses.data ?? []).map((w) => (
            <div key={w.id}>
              <p className={cn("mb-2 text-sm font-bold uppercase tracking-wide", WH_TONE[w.code]?.text)}>{w.name}</p>
              <ul className="space-y-1">
                {(categories.data ?? [])
                  .filter((c) => c.warehouse_id === w.id)
                  .map((c) => (
                    <li key={c.id} className="flex items-center justify-between rounded-xl bg-secondary/50 px-3 py-1.5 text-sm">
                      {c.name}
                      <button type="button" className="text-muted-foreground hover:text-destructive" aria-label="Remover" onClick={() => deleteCategory.mutate(c.id)}>
                        <Trash2 className="size-4" />
                      </button>
                    </li>
                  ))}
              </ul>
            </div>
          ))}
        </div>
      </section>

      <section className="rounded-2xl border bg-card p-5 shadow-sm">
        <h3 className="mb-3 text-lg font-bold">Zonas do edifício</h3>
        <form
          className="mb-4 flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            addZone.mutate();
          }}
        >
          <div className="min-w-48 flex-1 space-y-1.5">
            <label className="text-sm font-semibold">Nova zona</label>
            <Input value={zoneName} onChange={(e) => setZoneName(e.target.value)} className="h-11" placeholder="ex.: Sala de Fisioterapia" />
          </div>
          <Button type="submit" className="h-11" disabled={addZone.isPending}>
            <Plus className="!size-5" /> Adicionar
          </Button>
        </form>
        <div className="flex flex-wrap gap-2">
          {(zones.data ?? []).map((z) => (
            <button
              key={z.id}
              type="button"
              onClick={() => toggleZone.mutate({ id: z.id, active: !z.active })}
              className={cn("rounded-full border px-3 py-1.5 text-sm font-semibold", z.active ? "bg-card" : "bg-secondary text-muted-foreground line-through")}
              title={z.active ? "Clique para desativar" : "Clique para reativar"}
            >
              {z.name}
            </button>
          ))}
        </div>
      </section>

      <section className="rounded-2xl border bg-card p-5 shadow-sm text-sm text-muted-foreground">
        <h3 className="mb-2 text-lg font-bold text-foreground">Sessão</h3>
        <p>A sessão termina automaticamente após {Math.round(IDLE_TIMEOUT_MS / 60000)} minutos sem atividade, para proteger os computadores partilhados.</p>
      </section>
    </div>
  );
}
