import { createFileRoute, getRouteApi, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Eye, KeyRound, Lock, Pencil, Plus, Printer, ShieldOff, Users } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Field, PageHeader, TextField } from "@/components/app/form";
import { staffQuery, type StaffWithRoles } from "@/lib/queries";
import { useStepUp } from "@/components/app/StepUpDialog";
import {
  createStaff,
  issueProvisionalPin,
  issueProvisionalPinsForAll,
  listTotpStatus,
  resetStaffTotp,
  revealProvisionalCode,
  updateStaff,
  type ProvisionalPin,
} from "@/lib/staff.functions";
import { ROLE_LABELS, signOutEverywhere } from "@/lib/auth-client";
import type { AppRole } from "@/lib/auth.functions";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/gestao/funcionarios")({
  head: () => ({ meta: [{ title: "Funcionários — Gestão de Stocks" }] }),
  component: StaffPage,
});

const authRoute = getRouteApi("/_authenticated");
const ALL_ROLES: AppRole[] = ["auxiliar", "cozinha", "responsavel"];

type Form = { id?: string; name: string; roles: AppRole[]; active: boolean };

/** Estado do código de acesso: PIN pessoal (secreto), provisório por usar, ou expirado. */
function accessState(s: StaffWithRoles): "personal" | "provisional" | "expired" | "none" {
  if (!s.must_change_pin) return "personal";
  if (!s.pin_provisional_expires_at) return "none";
  return new Date(s.pin_provisional_expires_at) < new Date() ? "expired" : "provisional";
}

const escapeHtml = (v: string) =>
  v.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  );

/** Abre uma página só com a lista, para imprimir (e recortar uma tira por pessoa). */
function printCodes(codes: ProvisionalPin[]) {
  const w = window.open("", "_blank", "width=800,height=900");
  if (!w) {
    toast.error(
      "O browser bloqueou a janela de impressão. Permita janelas pop-up para esta página.",
    );
    return;
  }
  const rows = codes
    .map(
      (
        c,
      ) => `<div class="tira"><p class="nome">${escapeHtml(c.name)}</p>
      <p class="campo">N.º de funcionário: <strong>${c.employeeNumber}</strong></p><p class="campo">Código provisório:</p><p class="codigo">${c.code}</p>
      <p class="nota">Válido até ${escapeHtml(formatDateTime(c.expiresAt))}. Para entrar, escreva o seu número de funcionário e este código; depois escolha o seu PIN pessoal de 6 dígitos. Não partilhe.</p></div>`,
    )
    .join("");
  w.document
    .write(`<!doctype html><html lang="pt-PT"><head><meta charset="utf-8"><title>Códigos provisórios</title>
    <style>body{font-family:system-ui,sans-serif;margin:24px}h1{font-size:18px}.tira{border:1px dashed #999;padding:12px 16px;margin:0 0 12px;break-inside:avoid}
    .nome{font-weight:700;margin:0}.campo{margin:2px 0;font-size:14px}.codigo{font-size:32px;letter-spacing:.3em;font-family:ui-monospace,monospace;margin:4px 0}.nota{font-size:12px;color:#444;margin:0}</style>
    </head><body><h1>Códigos provisórios de acesso</h1>${rows}<script>window.onload=()=>window.print()</script></body></html>`);
  w.document.close();
}

function StaffPage() {
  const { me } = authRoute.useRouteContext();
  const staff = useQuery(staffQuery);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const create = useServerFn(createStaff);
  const update = useServerFn(updateStaff);
  const issueOne = useServerFn(issueProvisionalPin);
  const issueAll = useServerFn(issueProvisionalPinsForAll);
  const fetchTotp = useServerFn(listTotpStatus);
  const resetTotp = useServerFn(resetStaffTotp);
  const totp = useQuery({ queryKey: ["staff", "totp"], queryFn: () => fetchTotp() });
  const [totpTarget, setTotpTarget] = useState<StaffWithRoles | null>(null);
  const reveal = useServerFn(revealProvisionalCode);
  const [revealTarget, setRevealTarget] = useState<StaffWithRoles | null>(null);
  const [revealPin, setRevealPin] = useState("");
  const [revealError, setRevealError] = useState<string | null>(null);
  const [revealed, setRevealed] = useState<ProvisionalPin | null>(null);

  const closeReveal = () => {
    setRevealTarget(null);
    setRevealPin("");
    setRevealError(null);
    setRevealed(null);
  };

  const submitReveal = async () => {
    if (!revealTarget || revealPin.length !== 6) return;
    setBusy(true);
    setRevealError(null);
    try {
      const res = await reveal({ data: { staffId: revealTarget.id, pin: revealPin } });
      setRevealPin("");
      if (res.ok) setRevealed(res.provisional);
      else setRevealError(res.error);
    } catch (err) {
      setRevealError(err instanceof Error ? err.message : "Não foi possível mostrar o código");
    } finally {
      setBusy(false);
    }
  };
  const { confirmWithCode, stepUpDialog } = useStepUp();

  const [form, setForm] = useState<Form | null>(null);
  const [pinTarget, setPinTarget] = useState<StaffWithRoles | null>(null);
  const [confirmAll, setConfirmAll] = useState(false);
  /** Códigos acabados de gerar: mostrados uma única vez. */
  const [codes, setCodes] = useState<ProvisionalPin[] | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = () => queryClient.invalidateQueries({ queryKey: ["staff"] });
  const includesMe = !!codes?.some((c) => c.staffId === me.staff.id);

  /** Fecha a lista (depois de confirmar). Se o próprio código mudou, termina a sessão: tem de entrar com o código novo. */
  const closeCodes = async () => {
    if (!window.confirm("Fechar? Os códigos não voltam a ser mostrados.")) return;
    const mine = includesMe;
    setCodes(null);
    if (mine) {
      await signOutEverywhere(queryClient);
      navigate({ to: "/login", replace: true });
    }
  };

  const submitForm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form) return;
    const stepUpId = await confirmWithCode("staff_admin");
    if (!stepUpId) return;
    setBusy(true);
    try {
      if (form.id) {
        const res = await update({
          data: {
            staffId: form.id,
            name: form.name,
            active: form.active,
            roles: form.roles,
            stepUpId,
          },
        });
        if (!res.ok) {
          toast.error(res.error);
          return;
        }
        toast.success("Funcionário atualizado");
      } else {
        const res = await create({
          data: { name: form.name, roles: form.roles, stepUpId },
        });
        setCodes([res.provisional]);
        toast.success("Funcionário criado");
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

  const submitOne = async () => {
    if (!pinTarget) return;
    const stepUpId = await confirmWithCode("staff_admin");
    if (!stepUpId) return;
    setBusy(true);
    try {
      const res = await issueOne({ data: { staffId: pinTarget.id, stepUpId } });
      setCodes([res.provisional]);
      setPinTarget(null);
      await refresh();
    } catch (err) {
      console.error(err);
      toast.error(err instanceof Error ? err.message : "Erro ao gerar o código provisório");
    } finally {
      setBusy(false);
    }
  };

  const submitTotpReset = async () => {
    if (!totpTarget) return;
    const stepUpId = await confirmWithCode("staff_admin");
    if (!stepUpId) return;
    setBusy(true);
    try {
      await resetTotp({ data: { staffId: totpTarget.id, stepUpId } });
      toast.success(`App autenticadora de ${totpTarget.name} reposta`);
      setTotpTarget(null);
      await refresh();
    } catch (err) {
      console.error(err);
      toast.error(err instanceof Error ? err.message : "Erro ao repor a app autenticadora");
    } finally {
      setBusy(false);
    }
  };

  const submitAll = async () => {
    const stepUpId = await confirmWithCode("staff_admin");
    if (!stepUpId) return;
    setBusy(true);
    try {
      const res = await issueAll({ data: { stepUpId } });
      setCodes(res.provisional);
      setConfirmAll(false);
      await refresh();
    } catch (err) {
      console.error(err);
      toast.error(err instanceof Error ? err.message : "Erro ao gerar os códigos provisórios");
    } finally {
      setBusy(false);
    }
  };

  const toggleRole = (roles: AppRole[], r: AppRole) =>
    roles.includes(r) ? roles.filter((x) => x !== r) : [...roles, r];

  return (
    <div>
      <PageHeader
        title="Funcionários"
        description="Cada funcionário entra com o seu número e um PIN pessoal de 6 dígitos. O primeiro acesso é feito com um código provisório (válido 72 horas), gerado aqui. O PIN pessoal é secreto: ninguém o pode ver."
        actions={
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" className="h-11" onClick={() => setConfirmAll(true)}>
              <Users className="!size-5" /> Códigos para todos
            </Button>
            <Button
              className="h-11"
              onClick={() => setForm({ name: "", roles: ["auxiliar"], active: true })}
            >
              <Plus className="!size-5" /> Novo funcionário
            </Button>
          </div>
        }
      />
      <div className="overflow-hidden rounded-2xl border bg-card shadow-sm">
        <table className="w-full text-sm">
          <thead className="bg-secondary/60 text-left text-xs uppercase tracking-wide text-muted-foreground">
            <tr>
              <th className="px-4 py-3">N.º</th>
              <th className="px-4 py-3">Nome</th>
              <th className="px-4 py-3">Perfis</th>
              <th className="px-4 py-3">Código de acesso</th>
              <th className="px-4 py-3">Estado</th>
              <th className="px-4 py-3"></th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {(staff.data ?? []).map((s) => {
              const access = accessState(s);
              const isResp = s.roles.includes("responsavel");
              const hasTotp = !!totp.data?.includes(s.id);
              return (
                <tr key={s.id} className={cn(!s.active && "opacity-50")}>
                  <td className="px-4 py-2.5 font-mono font-semibold" data-testid="staff-number">
                    {s.employee_number}
                  </td>
                  <td className="px-4 py-2.5 font-semibold">
                    {s.name}
                    {s.id === me.staff.id ? (
                      <span className="ml-2 text-xs text-muted-foreground">(eu)</span>
                    ) : null}
                  </td>
                  <td className="px-4 py-2.5">
                    <div className="flex flex-wrap gap-1">
                      {s.roles.map((r) => (
                        <span
                          key={r}
                          className="rounded-full bg-secondary px-2 py-0.5 text-xs font-semibold"
                        >
                          {ROLE_LABELS[r]}
                        </span>
                      ))}
                    </div>
                  </td>
                  <td className="px-4 py-2.5">
                    {!s.active ? (
                      <span className="text-muted-foreground">—</span>
                    ) : access === "personal" ? (
                      <span className="flex items-center gap-1.5 text-muted-foreground" title="O PIN pessoal é secreto: ninguém o pode ver.">
                        <Lock className="size-4" /> PIN pessoal definido
                      </span>
                    ) : access === "provisional" ? (
                      <span className="flex flex-wrap items-center gap-2">
                        <span className="font-mono tracking-[0.3em]" aria-label="Código provisório escondido">
                          ••••••
                        </span>
                        <Button
                          variant="outline"
                          size="sm"
                          className="h-8 gap-1"
                          onClick={() => setRevealTarget(s)}
                        >
                          <Eye className="size-4" /> Mostrar
                        </Button>
                        <span className="block w-full text-xs text-accent">
                          Provisório, expira {formatDateTime(s.pin_provisional_expires_at!)}
                        </span>
                      </span>
                    ) : access === "expired" ? (
                      <span className="font-semibold text-destructive">Código provisório expirado</span>
                    ) : (
                      <span className="text-accent">PIN por definir</span>
                    )}
                  </td>
                  <td className="px-4 py-2.5">
                    <span className="text-muted-foreground">{s.active ? "Ativo" : "Inativo"}</span>
                    {s.active && isResp && totp.data ? (
                      <span
                        className={cn(
                          "block text-xs",
                          hasTotp ? "text-muted-foreground" : "text-accent",
                        )}
                      >
                        {hasTotp ? "App autenticadora associada" : "App autenticadora por associar"}
                      </span>
                    ) : null}
                  </td>
                  <td className="whitespace-nowrap px-2 py-2.5 text-right">
                    {s.active ? (
                      <Button
                        variant="ghost"
                        size="icon"
                        className="touch-target"
                        aria-label="Gerar código provisório"
                        title="Gerar código provisório"
                        onClick={() => setPinTarget(s)}
                      >
                        <KeyRound className="!size-5" />
                      </Button>
                    ) : null}
                    {hasTotp ? (
                      <Button
                        variant="ghost"
                        size="icon"
                        className="touch-target"
                        aria-label="Repor app autenticadora"
                        title="Repor app autenticadora"
                        onClick={() => setTotpTarget(s)}
                      >
                        <ShieldOff className="!size-5" />
                      </Button>
                    ) : null}
                    <Button
                      variant="ghost"
                      size="icon"
                      className="touch-target"
                      aria-label="Editar"
                      onClick={() =>
                        setForm({
                          id: s.id,
                          name: s.name,
                          roles: s.roles,
                          active: s.active,
                        })
                      }
                    >
                      <Pencil className="!size-5" />
                    </Button>
                  </td>
                </tr>
              );
            })}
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
              <TextField
                label="Nome"
                value={form.name}
                onChange={(v) => setForm({ ...form, name: v })}
                required
              />
              {!form.id ? (
                <p className="rounded-xl bg-secondary/60 p-3 text-sm">
                  Ao guardar é gerado um <strong>código provisório</strong> (válido 72 horas).
                  Entregue-o pessoalmente: no primeiro acesso o funcionário escolhe o seu PIN.
                </p>
              ) : null}
              <Field label="Perfis">
                <div className="flex flex-wrap gap-4 pt-1">
                  {ALL_ROLES.map((r) => (
                    <div key={r} className="flex items-center gap-2">
                      <Checkbox
                        id={`role-${r}`}
                        checked={form.roles.includes(r)}
                        onCheckedChange={() =>
                          setForm({ ...form, roles: toggleRole(form.roles, r) })
                        }
                      />
                      <Label htmlFor={`role-${r}`}>{ROLE_LABELS[r]}</Label>
                    </div>
                  ))}
                </div>
              </Field>
              {form.id && form.id !== me.staff.id ? (
                <div className="flex items-center gap-2">
                  <Checkbox
                    id="staff-active"
                    checked={form.active}
                    onCheckedChange={(v) => setForm({ ...form, active: v === true })}
                  />
                  <Label htmlFor="staff-active">Ativo</Label>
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
                <Button
                  type="submit"
                  className="h-11"
                  disabled={busy || form.roles.length === 0 || form.name.trim().length < 2}
                >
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
            <DialogTitle>Novo código provisório para {pinTarget?.name}</DialogTitle>
            <DialogDescription>
              O PIN atual deixa de funcionar. O funcionário entra com o código provisório (válido 72
              horas) e escolhe um PIN novo.
              {pinTarget?.id === me.staff.id
                ? " Atenção: é o seu próprio acesso — terá de entrar de novo com o código."
                : ""}
            </DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2">
            <Button variant="outline" className="h-11" onClick={() => setPinTarget(null)}>
              Cancelar
            </Button>
            <Button className="h-11" onClick={submitOne} disabled={busy}>
              Gerar código
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={!!totpTarget} onOpenChange={(o) => !o && setTotpTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Repor a app autenticadora de {totpTarget?.name}?</DialogTitle>
            <DialogDescription>
              Use quando o telemóvel foi perdido, trocado ou a app apagada. O código da app atual
              deixa de servir; na próxima ação que pedir confirmação, a pessoa associa a app de
              novo (com o seu PIN e o QR).
              {totpTarget?.id === me.staff.id
                ? " Atenção: é a sua própria app — terá de a associar de novo."
                : ""}
            </DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2">
            <Button variant="outline" className="h-11" onClick={() => setTotpTarget(null)}>
              Cancelar
            </Button>
            <Button className="h-11" onClick={submitTotpReset} disabled={busy}>
              Repor
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={!!revealTarget} onOpenChange={(o) => !o && closeReveal()}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Código provisório de {revealTarget?.name}</DialogTitle>
            <DialogDescription>
              {revealed
                ? "Entregue pessoalmente. Deixa de existir quando o funcionário escolher o seu PIN."
                : "Para ver o código, confirme com o seu PIN."}
            </DialogDescription>
          </DialogHeader>
          {revealed ? (
            <div className="space-y-3">
              <div className="rounded-xl border p-4 text-center">
                <p className="text-sm text-muted-foreground">N.º de funcionário {revealed.employeeNumber}</p>
                <p className="mt-1 font-mono text-4xl tracking-[0.3em]" data-testid="revealed-code">
                  {revealed.code}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  válido até {formatDateTime(revealed.expiresAt)}
                </p>
              </div>
              <div className="flex justify-end gap-2">
                <Button variant="outline" className="h-11 gap-2" onClick={() => printCodes([revealed])}>
                  <Printer className="!size-5" /> Imprimir
                </Button>
                <Button className="h-11" onClick={closeReveal}>
                  Fechar
                </Button>
              </div>
            </div>
          ) : (
            <form
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                void submitReveal();
              }}
            >
              <Input
                value={revealPin}
                onChange={(e) => setRevealPin(e.target.value.replace(/\D/g, "").slice(0, 6))}
                type="password"
                inputMode="numeric"
                autoComplete="off"
                placeholder="O meu PIN"
                aria-label="O meu PIN"
                className="h-12 text-center text-2xl tracking-[0.3em]"
                autoFocus
              />
              {revealError ? <p className="text-sm text-destructive">{revealError}</p> : null}
              <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" className="h-11" onClick={closeReveal}>
                  Cancelar
                </Button>
                <Button type="submit" className="h-11" disabled={busy || revealPin.length !== 6}>
                  Mostrar código
                </Button>
              </div>
            </form>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={confirmAll} onOpenChange={setConfirmAll}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Gerar códigos provisórios para todos?</DialogTitle>
            <DialogDescription>
              Todos os funcionários ativos — incluindo você — ficam com um código provisório novo
              (válido 72 horas) e os PINs atuais deixam de funcionar. A lista é mostrada{" "}
              <strong>uma única vez</strong>: imprima-a e entregue a cada pessoa o seu código.
            </DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2">
            <Button variant="outline" className="h-11" onClick={() => setConfirmAll(false)}>
              Cancelar
            </Button>
            <Button className="h-11" onClick={submitAll} disabled={busy}>
              Gerar códigos
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog
        open={!!codes}
        onOpenChange={(o) => {
          if (!o) void closeCodes();
        }}
      >
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {codes && codes.length > 1 ? "Códigos provisórios" : "Código provisório"}
            </DialogTitle>
            <DialogDescription>
              Mostrado só agora. Entregue pessoalmente; no primeiro acesso, cada pessoa escolhe o
              seu PIN.
            </DialogDescription>
          </DialogHeader>
          <ul className="max-h-[50vh] divide-y overflow-y-auto rounded-xl border">
            {(codes ?? []).map((c) => (
              <li
                key={c.staffId}
                data-name={c.name}
                data-number={c.employeeNumber}
                data-code={c.code}
                className="flex items-center justify-between gap-3 px-4 py-2.5"
              >
                <span className="min-w-0">
                  <span className="block truncate font-semibold">
                    <span className="mr-2 font-mono text-muted-foreground">n.º {c.employeeNumber}</span>
                    {c.name}
                  </span>
                  <span className="block text-xs text-muted-foreground">
                    válido até {formatDateTime(c.expiresAt)}
                  </span>
                </span>
                <span className="font-mono text-2xl tracking-[0.3em]">{c.code}</span>
              </li>
            ))}
          </ul>
          {includesMe ? (
            <p className="rounded-xl bg-accent/15 p-3 text-sm">
              O seu acesso também mudou. Depois de imprimir, saia e entre com o seu código
              provisório para escolher o PIN novo.
            </p>
          ) : null}
          <div className="flex justify-end gap-2">
            <Button
              variant="outline"
              className="h-11 gap-2"
              onClick={() => codes && printCodes(codes)}
            >
              <Printer className="!size-5" /> Imprimir
            </Button>
            <Button className="h-11" onClick={() => void closeCodes()}>
              Fechar
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
