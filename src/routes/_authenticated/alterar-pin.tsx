import { createFileRoute, getRouteApi, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { KeyRound } from "lucide-react";
import { toast } from "sonner";
import { changeMyPin } from "@/lib/auth.functions";
import { meQuery } from "@/lib/queries";
import { AppShell } from "@/components/app/AppShell";
import { NumPad, PinDots } from "@/components/app/NumPad";

export const Route = createFileRoute("/_authenticated/alterar-pin")({
  head: () => ({ meta: [{ title: "Alterar PIN — Gestão de Stocks" }] }),
  component: ChangePinPage,
});

const authRoute = getRouteApi("/_authenticated");

function ChangePinPage() {
  const { me } = authRoute.useRouteContext();
  /** current: PIN atual ou código provisório (S10); new: PIN novo; confirm: repetição. */
  const [step, setStep] = useState<"current" | "new" | "confirm">("current");
  const [current, setCurrent] = useState("");
  const [first, setFirst] = useState("");
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const change = useServerFn(changeMyPin);
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const restart = () => {
    setPin("");
    setFirst("");
    setCurrent("");
    setStep("current");
  };

  const submit = async () => {
    if (pin.length !== 6) return;
    if (step === "current") {
      setCurrent(pin);
      setPin("");
      setStep("new");
      return;
    }
    if (step === "new") {
      setFirst(pin);
      setPin("");
      setStep("confirm");
      return;
    }
    if (pin !== first) {
      toast.error("Os PINs não coincidem. Tente de novo.");
      setPin("");
      setFirst("");
      setStep("new");
      return;
    }
    setBusy(true);
    try {
      const res = await change({ data: { currentPin: current, newPin: pin } });
      if (!res.ok) {
        toast.error(res.error);
        restart();
        return;
      }
      toast.success("PIN alterado com sucesso");
      // Descartar a cache: ensureQueryData devolveria a versão antiga (mustChangePin: true).
      queryClient.removeQueries({ queryKey: meQuery.queryKey });
      navigate({ to: "/", replace: true });
    } catch (e) {
      console.error(e);
      toast.error("Não foi possível alterar o PIN");
    } finally {
      setBusy(false);
    }
  };

  return (
    <AppShell me={me} title="Alterar PIN" backTo={me.staff.mustChangePin ? undefined : "/inicio"}>
      <div className="mx-auto max-w-sm">
        <div className="mb-6 text-center">
          <div className="mx-auto mb-3 flex size-14 items-center justify-center rounded-2xl bg-accent/15 text-accent">
            <KeyRound className="size-7" />
          </div>
          <h2 className="text-xl font-bold">
            {step === "current"
              ? me.staff.mustChangePin
                ? "Introduza o código provisório"
                : "Introduza o seu PIN atual"
              : step === "new"
                ? "Escolha o seu novo PIN"
                : "Repita o novo PIN"}
          </h2>
          <p className="mt-1 text-muted-foreground">
            {step === "current"
              ? me.staff.mustChangePin
                ? "O código de 6 dígitos que o responsável lhe entregou."
                : "Para confirmar que é mesmo você."
              : me.staff.mustChangePin
                ? "Por segurança, tem de definir um PIN pessoal de 6 dígitos."
                : "6 dígitos. Não partilhe o seu PIN."}
          </p>
        </div>
        <div className="rounded-3xl border bg-card p-6 shadow-sm">
          <div className="mb-6">
            <PinDots length={pin.length} />
          </div>
          <NumPad
            onDigit={(d) => setPin((p) => (p.length < 6 ? p + d : p))}
            onBackspace={() => setPin((p) => p.slice(0, -1))}
            onSubmit={submit}
            disabled={busy}
            canSubmit={pin.length === 6}
            submitLabel={step === "confirm" ? "Guardar" : "Seguinte"}
          />
        </div>
      </div>
    </AppShell>
  );
}
