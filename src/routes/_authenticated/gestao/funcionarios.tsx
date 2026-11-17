import { createFileRoute, getRouteApi } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { KeyRound, Pencil, Plus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Field, PageHeader, TextField } from "@/components/app/form";
import { staffQuery, type StaffWithRoles } from "@/lib/queries";
import { useStepUp } from "@/components/app/StepUpDialog";
import { normalizePhone } from "@/lib/phone";
import { createStaff, resetStaffPin, updateStaff } from "@/lib/staff.functions";
import { ROLE_LABELS } from "@/lib/auth-client";
import type { AppRole } from "@/lib/auth.functions";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/gestao/funcionarios")({
  head: () => ({ meta: [{ title: "Funcionários — Gestão de Stocks" }] }),
  component: StaffPage,
});

const authRoute = getRouteApi("/_authenticated");
const ALL_ROLES: AppRole[] = ["auxiliar", "cozinha", "responsavel"];

/** PIN aleatório de 6 dígitos (gerador criptográfico). */
function randomPin() {
  const n = crypto.getRandomValues(new Uint32Array(1))[0]! % 900_000;
  return String(100_000 + n);
}

type Form = { id?: string; name: string; pin: string; roles: AppRole[]; active: boolean; phone: string };

function StaffPage() {
  const { me } = authRoute.useRouteContext();
  const staff = useQuery(staffQuery);
  const queryClient = useQueryClient();
  const create = useServerFn(createStaff);
  const update = useServerFn(updateStaff);
  const resetPin = useServerFn(resetStaffPin);
  const { confirmWithCode, stepUpDialog } = useStepUp();

  const [form, setForm] = useState<Form | null>(null);
  const [pinTarget, setPinTarget] = useState<StaffWithRoles | null>(null);
  const [newPin, setNewPin] = useState("");
  const [busy, setBusy] = useState(false);

  const refresh = () => queryClient.invalidateQueries({ queryKey: ["staff"] });

  const submitForm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form) return;
    if (form.phone.trim() && !normalizePhone(form.phone)) {
      toast.error("Telemóvel inválido (ex.: 912 345 678 ou +351 912 345 678)");
      return;
    }
    if (form.roles.includes("responsavel") && !form.phone.trim()) {
      toast.warning("Sem telemóvel, este responsável não poderá confirmar ações sensíveis (código por WhatsApp).", { duration: 8000 });
    }
    const stepUpId = await confirmWithCode("staff_admin");
    if (!stepUpId) return;
    setBusy(true);
    try {
      if (form.id) {
        const res = await update({ data: { staffId: form.id, name: form.name, active: form.active, roles: form.roles, phone: form.phone, stepUpId } });
        if (!res.ok) {
          toast.error(res.error);
          return;
        }
        toast.success("Funcionário atualizado");
      } else {
        const res = await create({ data: { name: form.name, pin: form.pin, roles: form.roles, phone: form.phone, stepUpId } });
        if (!res.ok) {
          toast.error(res.error);
          return;
        }
        toast.success(`Funcionário criado. PIN inicial: ${form.pin}`, { duration: 10000 });
      }
      await refresh();
      setForm(null);
    } catch (err) {
      console.error(err);
      toast.error(err instanceof Error ? err.message : "Erro ao guardar");
    } finally {
      setBusy(false);
    }
  };

  const submitPin = async () => {
    if (!pinTarget) return;
    const stepUpId = await confirmWithCode("staff_admin");
    if (!stepUpId) return;
    setBusy(true);
    try {
      const res = await resetPin({ data: { staffId: pinTarget.id, pin: newPin, stepUpId } });
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      toast.success(`PIN de ${pinTarget.name} redefinido para ${newPin}. Terá de o alterar no próximo acesso.`, { duration: 10000 });
      await refresh();
      setPinTarget(null);
    } catch (err) {
      console.error(err);
      toast.error(err instanceof Error ? err.message : "Erro ao redefinir PIN");
    } finally {
      setBusy(false);
    }
  };

  const toggleRole = (roles: AppRole[], r: AppRole) => (roles.includes(r) ? roles.filter((x) => x !== r) : [...roles, r]);

  return (
    <div>
      <PageHeader
        title="Funcionários"
        description="Cada funcionário entra com um PIN pessoal de 6 dígitos."
        actions={
          <Button className="h-11" onClick={() => setForm({ name: "", pin: randomPin(), roles: ["auxiliar"], active: true, phone: "" })}>
            <Plus className="!size-5" /> Novo funcionário
          </Button>
        }
      />
      <div className="overflow-hidden rounded-2xl border bg-card shadow-sm">
        <table className="w-full text-sm">
          <thead className="bg-secondary/60 text-left text-xs uppercase tracking-wide text-muted-foreground">
            <tr>
              <th className="px-4 py-3">Nome</th>
              <th className="px-4 py-3">Perfis</th>
              <th className="px-4 py-3">Estado</th>
              <th className="px-4 py-3"></th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {(staff.data ?? []).map((s) => (
              <tr key={s.id} className={cn(!s.active && "opacity-50")}>
                <td className="px-4 py-2.5 font-semibold">
                  {s.name}
                  {s.id === me.staff.id ? <span className="ml-2 text-xs text-muted-foreground">(eu)</span> : null}
                </td>
                <td className="px-4 py-2.5">
                  <div className="flex flex-wrap gap-1">
                    {s.roles.map((r) => (
                      <span key={r} className="rounded-full bg-secondary px-2 py-0.5 text-xs font-semibold">
                        {ROLE_LABELS[r]}
                      </span>
                    ))}
                  </div>
                </td>
                <td className="px-4 py-2.5 text-muted-foreground">
                  {s.active ? "Ativo" : "Inativo"}
                  {s.must_change_pin ? " · PIN por definir" : ""}
                </td>
                <td className="px-2 py-2.5 text-right whitespace-nowrap">
                  <Button variant="ghost" size="icon" className="touch-target" aria-label="Redefinir PIN" onClick={() => { setPinTarget(s); setNewPin(randomPin()); }}>
                    <KeyRound className="!size-5" />
                  </Button>
                  <Button variant="ghost" size="icon" className="touch-target" aria-label="Editar" onClick={() => setForm({ id: s.id, name: s.name, pin: "", roles: s.roles, active: s.active, phone: s.phone ?? "" })}>
                    <Pencil className="!size-5" />
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <Dialog open={!!form} onOpenChange={(o) => !o && setForm(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{form?.id ? "Editar funcionário" : "Novo funcionário"}</DialogTitle>
          </DialogHeader>
          {form ? (
            <form className="space-y-4" onSubmit={submitForm}>
              <TextField label="Nome" value={form.name} onChange={(v) => setForm({ ...form, name: v })} required />
              {!form.id ? (
                <TextField label="PIN inicial" hint="O funcionário será obrigado a alterá-lo no primeiro acesso." value={form.pin} onChange={(v) => setForm({ ...form, pin: v.replace(/\D/g, "").slice(0, 6) })} inputMode="numeric" />
              ) : null}
              <TextField
                label="Telemóvel (WhatsApp)"
                hint="Obrigatório para responsáveis: recebe os códigos de confirmação."
                value={form.phone}
                onChange={(v) => setForm({ ...form, phone: v })}
                inputMode="numeric"
                placeholder="912 345 678"
              />
              <Field label="Perfis">
                <div className="flex flex-wrap gap-4 pt-1">
                  {ALL_ROLES.map((r) => (
                    <div key={r} className="flex items-center gap-2">
                      <Checkbox id={`role-${r}`} checked={form.roles.includes(r)} onCheckedChange={() => setForm({ ...form, roles: toggleRole(form.roles, r) })} />
                      <Label htmlFor={`role-${r}`}>{ROLE_LABELS[r]}</Label>
                    </div>
                  ))}
                </div>
              </Field>
              {form.id && form.id !== me.staff.id ? (
                <div className="flex items-center gap-2">
                  <Checkbox id="staff-active" checked={form.active} onCheckedChange={(v) => setForm({ ...form, active: v === true })} />
                  <Label htmlFor="staff-active">Ativo</Label>
                </div>
              ) : null}
              <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" className="h-11" onClick={() => setForm(null)}>
                  Cancelar
                </Button>
                <Button type="submit" className="h-11" disabled={busy || form.roles.length === 0 || (!form.id && form.pin.length !== 6)}>
                  Guardar
                </Button>
              </div>
            </form>
          ) : null}
        </DialogContent>
      </Dialog>

      {stepUpDialog}
      <Dialog open={!!pinTarget} onOpenChange={(o) => !o && setPinTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Redefinir PIN de {pinTarget?.name}</DialogTitle>
          </DialogHeader>
          <TextField label="Novo PIN temporário" hint="Comunique-o pessoalmente. Terá de ser alterado no próximo acesso." value={newPin} onChange={(v) => setNewPin(v.replace(/\D/g, "").slice(0, 6))} inputMode="numeric" />
          <div className="flex justify-end gap-2">
            <Button variant="outline" className="h-11" onClick={() => setPinTarget(null)}>
              Cancelar
            </Button>
            <Button className="h-11" onClick={submitPin} disabled={busy || newPin.length !== 6}>
              Redefinir
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
