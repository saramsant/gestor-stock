import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";
import { Pencil, Plus, Upload } from "lucide-react";
import { toast } from "sonner";
import Papa from "papaparse";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { PageHeader, TextField } from "@/components/app/form";
import { SearchBox } from "@/components/app/exit-ui";
import { residentsQuery, type Resident } from "@/lib/queries";
import { importResidents } from "@/lib/stock.functions";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/gestao/utentes")({
  head: () => ({ meta: [{ title: "Utentes — Gestão de Stocks" }] }),
  component: ResidentsPage,
});

type Form = { id?: string; name: string; room: string; wing: string; active: boolean };
type ImportRow = { name: string; room: string; wing: string };

const KEYS = {
  name: ["nome", "name", "utente"],
  room: ["quarto", "room", "nº quarto", "n quarto"],
  wing: ["ala", "wing", "piso", "sector", "setor"],
};

function pick(row: Record<string, unknown>, keys: string[]) {
  const entry = Object.entries(row).find(([k]) => keys.includes(k.trim().toLowerCase()));
  return entry ? String(entry[1] ?? "").trim() : "";
}

function ResidentsPage() {
  const residents = useQuery(residentsQuery(true));
  const queryClient = useQueryClient();
  const importFn = useServerFn(importResidents);
  const fileRef = useRef<HTMLInputElement>(null);

  const [q, setQ] = useState("");
  const [form, setForm] = useState<Form | null>(null);
  const [preview, setPreview] = useState<ImportRow[] | null>(null);
  const [importing, setImporting] = useState(false);

  const list = useMemo(() => {
    const s = q.trim().toLowerCase();
    return (residents.data ?? []).filter((r) => !s || r.name.toLowerCase().includes(s) || (r.room ?? "").toLowerCase().includes(s));
  }, [residents.data, q]);

  const save = useMutation({
    mutationFn: async (f: Form) => {
      const payload = { name: f.name.trim(), room: f.room.trim() || null, wing: f.wing.trim() || null, active: f.active };
      if (!payload.name) throw new Error("Indique o nome");
      const res = f.id ? await supabase.from("residents").update(payload).eq("id", f.id) : await supabase.from("residents").insert(payload);
      if (res.error) throw res.error;
    },
    onSuccess: () => {
      toast.success("Utente guardado");
      queryClient.invalidateQueries({ queryKey: ["residents"] });
      setForm(null);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const onFile = async (file: File) => {
    try {
      let rows: Record<string, unknown>[] = [];
      if (/\.(xlsx|xls)$/i.test(file.name)) {
        const XLSX = await import("xlsx");
        const wb = XLSX.read(await file.arrayBuffer(), { type: "array" });
        const sheet = wb.Sheets[wb.SheetNames[0]!]!;
        rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: "" });
      } else {
        const text = await file.text();
        const parsed = Papa.parse<Record<string, unknown>>(text, { header: true, skipEmptyLines: true });
        rows = parsed.data;
      }
      const mapped = rows
        .map((r) => ({ name: pick(r, KEYS.name), room: pick(r, KEYS.room), wing: pick(r, KEYS.wing) }))
        .filter((r) => r.name);
      if (mapped.length === 0) {
        toast.error("Não foram encontradas linhas com a coluna 'Nome'.");
        return;
      }
      setPreview(mapped);
    } catch (e) {
      console.error(e);
      toast.error("Não foi possível ler o ficheiro");
    } finally {
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const confirmImport = async () => {
    if (!preview) return;
    setImporting(true);
    try {
      const res = await importFn({ data: { rows: preview } });
      toast.success(`${res.count} utentes importados${res.skipped ? ` · ${res.skipped} já existiam ou estavam repetidos (ignorados)` : ""}`);
      await queryClient.invalidateQueries({ queryKey: ["residents"] });
      setPreview(null);
    } catch (e) {
      console.error(e);
      toast.error("Erro ao importar");
    } finally {
      setImporting(false);
    }
  };

  return (
    <div>
      <PageHeader
        title="Utentes"
        description="Lista de utentes para associar às saídas de higiene."
        actions={
          <>
            <input ref={fileRef} type="file" accept=".csv,.xlsx,.xls" className="hidden" onChange={(e) => e.target.files?.[0] && onFile(e.target.files[0])} />
            <Button variant="outline" className="h-11" onClick={() => fileRef.current?.click()}>
              <Upload className="!size-5" /> Importar CSV/Excel
            </Button>
            <Button className="h-11" onClick={() => setForm({ name: "", room: "", wing: "", active: true })}>
              <Plus className="!size-5" /> Novo utente
            </Button>
          </>
        }
      />
      <p className="mb-4 text-sm text-muted-foreground">
        Ficheiro de importação: colunas <strong>Nome</strong> (obrigatória), <strong>Quarto</strong> e <strong>Ala</strong> (opcionais), com cabeçalho na primeira linha.
      </p>
      <SearchBox value={q} onChange={setQ} placeholder="Procurar utente…" />
      <div className="overflow-hidden rounded-2xl border bg-card shadow-sm">
        <table className="w-full text-sm">
          <thead className="bg-secondary/60 text-left text-xs uppercase tracking-wide text-muted-foreground">
            <tr>
              <th className="px-4 py-3">Nome</th>
              <th className="px-4 py-3">Quarto</th>
              <th className="px-4 py-3">Ala</th>
              <th className="px-4 py-3">Estado</th>
              <th className="px-4 py-3"></th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {list.map((r: Resident) => (
              <tr key={r.id} className={cn(!r.active && "opacity-50")}>
                <td className="px-4 py-2.5 font-semibold">{r.name}</td>
                <td className="px-4 py-2.5">{r.room ?? "—"}</td>
                <td className="px-4 py-2.5">{r.wing ?? "—"}</td>
                <td className="px-4 py-2.5">{r.active ? "Ativo" : "Inativo"}</td>
                <td className="px-2 py-2.5 text-right">
                  <Button variant="ghost" size="icon" className="touch-target" aria-label="Editar" onClick={() => setForm({ id: r.id, name: r.name, room: r.room ?? "", wing: r.wing ?? "", active: r.active })}>
                    <Pencil className="!size-5" />
                  </Button>
                </td>
              </tr>
            ))}
            {list.length === 0 ? (
              <tr>
                <td colSpan={5} className="px-4 py-10 text-center text-muted-foreground">
                  Ainda não há utentes. Adicione manualmente ou importe um ficheiro.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>

      <Dialog open={!!form} onOpenChange={(o) => !o && setForm(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{form?.id ? "Editar utente" : "Novo utente"}</DialogTitle>
          </DialogHeader>
          {form ? (
            <form
              className="space-y-4"
              onSubmit={(e) => {
                e.preventDefault();
                save.mutate(form);
              }}
            >
              <TextField label="Nome" value={form.name} onChange={(v) => setForm({ ...form, name: v })} required />
              <div className="grid grid-cols-2 gap-4">
                <TextField label="Quarto" value={form.room} onChange={(v) => setForm({ ...form, room: v })} />
                <TextField label="Ala / Piso" value={form.wing} onChange={(v) => setForm({ ...form, wing: v })} />
              </div>
              {form.id ? (
                <div className="flex items-center gap-2">
                  <Checkbox id="res-active" checked={form.active} onCheckedChange={(v) => setForm({ ...form, active: v === true })} />
                  <Label htmlFor="res-active">Ativo</Label>
                </div>
              ) : null}
              <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" className="h-11" onClick={() => setForm(null)}>
                  Cancelar
                </Button>
                <Button type="submit" className="h-11" disabled={save.isPending}>
                  Guardar
                </Button>
              </div>
            </form>
          ) : null}
        </DialogContent>
      </Dialog>

      <Dialog open={!!preview} onOpenChange={(o) => !o && setPreview(null)}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>Pré-visualização da importação ({preview?.length ?? 0} utentes)</DialogTitle>
          </DialogHeader>
          <div className="max-h-96 overflow-y-auto rounded-xl border">
            <table className="w-full text-sm">
              <thead className="bg-secondary/60 text-left text-xs uppercase text-muted-foreground">
                <tr>
                  <th className="px-3 py-2">Nome</th>
                  <th className="px-3 py-2">Quarto</th>
                  <th className="px-3 py-2">Ala</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {(preview ?? []).map((r, i) => (
                  <tr key={i}>
                    <td className="px-3 py-1.5">{r.name}</td>
                    <td className="px-3 py-1.5">{r.room || "—"}</td>
                    <td className="px-3 py-1.5">{r.wing || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" className="h-11" onClick={() => setPreview(null)}>
              Cancelar
            </Button>
            <Button className="h-11" onClick={confirmImport} disabled={importing}>
              {importing ? "A importar…" : "Confirmar importação"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
