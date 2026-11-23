import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Pencil, Plus } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { PageHeader, TextField } from "@/components/app/form";
import { suppliersQuery, type Supplier } from "@/lib/queries";
import { isValidNif, normalizeNif } from "@/lib/nif";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/gestao/fornecedores")({
  head: () => ({ meta: [{ title: "Fornecedores — Gestão de Stocks" }] }),
  component: SuppliersPage,
});

type Form = {
  id?: string;
  name: string;
  nif: string;
  phone: string;
  email: string;
  notes: string;
  active: boolean;
};
const empty: Form = { name: "", nif: "", phone: "", email: "", notes: "", active: true };

function SuppliersPage() {
  const suppliers = useQuery(suppliersQuery);
  const queryClient = useQueryClient();
  const [form, setForm] = useState<Form | null>(null);

  const save = useMutation({
    mutationFn: async (f: Form) => {
      const payload = {
        name: f.name.trim(),
        nif: f.nif.trim() ? normalizeNif(f.nif) : null,
        phone: f.phone.trim() || null,
        email: f.email.trim() || null,
        notes: f.notes.trim() || null,
        active: f.active,
      };
      if (!payload.name) throw new Error("Indique o nome");
      if (payload.nif && !isValidNif(payload.nif)) {
        throw new Error(
          "NIF inválido: confira os 9 dígitos (ou use o prefixo do país, ex.: ESB12345678)",
        );
      }
      const res = f.id
        ? await supabase.from("suppliers").update(payload).eq("id", f.id)
        : await supabase.from("suppliers").insert(payload);
      if (res.error) throw res.error;
    },
    onSuccess: () => {
      toast.success("Fornecedor guardado");
      queryClient.invalidateQueries({ queryKey: ["suppliers"] });
      setForm(null);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <div>
      <PageHeader
        title="Fornecedores"
        actions={
          <Button className="h-11" onClick={() => setForm(empty)}>
            <Plus className="!size-5" /> Novo fornecedor
          </Button>
        }
      />
      <div className="overflow-hidden rounded-2xl border bg-card shadow-sm">
        <table className="w-full text-sm">
          <thead className="bg-secondary/60 text-left text-xs uppercase tracking-wide text-muted-foreground">
            <tr>
              <th className="px-4 py-3">Nome</th>
              <th className="px-4 py-3">NIF</th>
              <th className="px-4 py-3">Contacto</th>
              <th className="px-4 py-3"></th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {(suppliers.data ?? []).map((s: Supplier) => (
              <tr key={s.id} className={cn(!s.active && "opacity-50")}>
                <td className="px-4 py-2.5 font-semibold">
                  {s.name}
                  {!s.active ? (
                    <span className="ml-2 text-xs text-muted-foreground">Inativo</span>
                  ) : null}
                </td>
                <td className="px-4 py-2.5">{s.nif ?? "—"}</td>
                <td className="px-4 py-2.5 text-muted-foreground">
                  {[s.phone, s.email].filter(Boolean).join(" · ") || "—"}
                </td>
                <td className="px-2 py-2.5 text-right">
                  <Button
                    variant="ghost"
                    size="icon"
                    className="touch-target"
                    aria-label="Editar"
                    onClick={() =>
                      setForm({
                        id: s.id,
                        name: s.name,
                        nif: s.nif ?? "",
                        phone: s.phone ?? "",
                        email: s.email ?? "",
                        notes: s.notes ?? "",
                        active: s.active,
                      })
                    }
                  >
                    <Pencil className="!size-5" />
                  </Button>
                </td>
              </tr>
            ))}
            {suppliers.data?.length === 0 ? (
              <tr>
                <td colSpan={4} className="px-4 py-10 text-center text-muted-foreground">
                  Sem fornecedores.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>

      <Dialog open={!!form} onOpenChange={(o) => !o && setForm(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{form?.id ? "Editar fornecedor" : "Novo fornecedor"}</DialogTitle>
          </DialogHeader>
          {form ? (
            <form
              className="space-y-4"
              onSubmit={(e) => {
                e.preventDefault();
                save.mutate(form);
              }}
            >
              <TextField
                label="Nome"
                value={form.name}
                onChange={(v) => setForm({ ...form, name: v })}
                required
              />
              <div className="grid grid-cols-2 gap-4">
                <TextField
                  label="NIF"
                  value={form.nif}
                  onChange={(v) => setForm({ ...form, nif: v })}
                  inputMode="numeric"
                />
                <TextField
                  label="Telefone"
                  value={form.phone}
                  onChange={(v) => setForm({ ...form, phone: v })}
                />
              </div>
              <TextField
                label="Email"
                type="email"
                value={form.email}
                onChange={(v) => setForm({ ...form, email: v })}
              />
              <TextField
                label="Notas"
                value={form.notes}
                onChange={(v) => setForm({ ...form, notes: v })}
              />
              {form.id ? (
                <div className="flex items-center gap-2">
                  <Checkbox
                    id="sup-active"
                    checked={form.active}
                    onCheckedChange={(v) => setForm({ ...form, active: v === true })}
                  />
                  <Label htmlFor="sup-active">Ativo</Label>
                </div>
              ) : null}
              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  className="h-11"
                  onClick={() => setForm(null)}
                >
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
    </div>
  );
}
