import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";
import { ArrowLeft, Package } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { loginWithPin } from "@/lib/auth.functions";
import { getDeviceId, homeFor, isSessionStale, markActivity, signOutEverywhere } from "@/lib/auth-client";
import { NumPad, PinDots } from "@/components/app/NumPad";

export const Route = createFileRoute("/login")({
  ssr: false,
  head: () => ({
    meta: [
      { title: "Entrar — Gestão de Stocks do Lar" },
      { name: "description", content: "Introduza o seu número de funcionário e o seu código para aceder à gestão de stocks do lar." },
      { property: "og:title", content: "Entrar — Gestão de Stocks do Lar" },
      { property: "og:description", content: "Introduza o seu número de funcionário e o seu código para aceder à gestão de stocks do lar." },
    ],
  }),
  component: LoginPage,
});

function LoginPage() {
  /** Passo 1: número de funcionário; passo 2: código (PIN ou código provisório). */
  const [number, setNumber] = useState("");
  const [step, setStep] = useState<"number" | "pin">("number");
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const login = useServerFn(loginWithPin);
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  useEffect(() => {
    supabase.auth.getSession().then(async ({ data }) => {
      if (!data.session) return;
      if (isSessionStale()) await signOutEverywhere(queryClient);
      else navigate({ to: "/", replace: true });
    });
  }, [navigate, queryClient]);

  const toPin = useCallback(() => {
    if (!/^[1-9]\d{0,4}$/.test(number)) return;
    setError(null);
    setStep("pin");
  }, [number]);

  const backToNumber = () => {
    setPin("");
    setError(null);
    setStep("number");
  };

  const submit = useCallback(async () => {
    if (step !== "pin" || pin.length !== 6 || busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await login({ data: { number: Number(number), pin, deviceId: getDeviceId() } });
      if (!result.ok) {
        setError(result.error);
        setPin("");
        return;
      }
      markActivity();
      const { error: sessionError } = await supabase.auth.setSession(result.session);
      if (sessionError) throw sessionError;
      queryClient.clear();
      toast.success(`Olá, ${result.staff.name}!`);
      if (result.staff.mustChangePin) {
        navigate({ to: "/alterar-pin", replace: true });
      } else {
        navigate({ to: homeFor(result.roles), replace: true });
      }
    } catch (e) {
      console.error(e);
      setError("Não foi possível iniciar sessão. Tente novamente.");
      setPin("");
    } finally {
      setBusy(false);
    }
  }, [step, number, pin, busy, login, navigate, queryClient]);

  const addDigit = useCallback(
    (d: string) => {
      if (step === "number") setNumber((n) => (n.length < 5 && !(n === "" && d === "0") ? n + d : n));
      else setPin((p) => (p.length < 6 ? p + d : p));
    },
    [step],
  );
  const backspace = useCallback(() => {
    if (step === "number") setNumber((n) => n.slice(0, -1));
    else setPin((p) => p.slice(0, -1));
  }, [step]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (/^\d$/.test(e.key)) addDigit(e.key);
      else if (e.key === "Backspace") backspace();
      else if (e.key === "Enter") (step === "number" ? toPin : submit)();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [addDigit, backspace, step, toPin, submit]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4 py-8">
      <div className="w-full max-w-sm">
        <div className="mb-8 text-center">
          <div className="mx-auto mb-4 flex size-16 items-center justify-center rounded-2xl bg-primary text-primary-foreground shadow-md">
            <Package className="size-8" />
          </div>
          <h1 className="text-2xl font-bold">Gestão de Stocks</h1>
          <p className="mt-1 text-muted-foreground">
            {step === "number" ? "Introduza o seu número de funcionário" : "Introduza o seu código"}
          </p>
        </div>

        <div className="rounded-3xl border bg-card p-6 shadow-sm">
          {step === "number" ? (
            <div className="mb-6 text-center">
              <p className="text-sm font-semibold text-muted-foreground">N.º de funcionário</p>
              <p className="mt-1 min-h-10 text-4xl font-bold tracking-widest" aria-label="Número de funcionário" data-testid="employee-number">
                {number || <span className="text-muted-foreground/40">—</span>}
              </p>
            </div>
          ) : (
            <div className="mb-6">
              <button
                type="button"
                onClick={backToNumber}
                className="mb-3 flex items-center gap-1 text-sm font-semibold text-muted-foreground hover:text-foreground"
              >
                <ArrowLeft className="size-4" /> Funcionário n.º {number}
              </button>
              <div className="min-h-6">
                <PinDots length={pin.length} />
              </div>
            </div>
          )}
          {error ? (
            <p role="alert" className="mb-4 rounded-xl bg-destructive/10 px-3 py-2 text-center font-semibold text-destructive">
              {error}
            </p>
          ) : null}
          <NumPad
            onDigit={addDigit}
            onBackspace={backspace}
            onSubmit={step === "number" ? toPin : submit}
            disabled={busy}
            canSubmit={step === "number" ? number.length > 0 : pin.length === 6}
            submitLabel={busy ? "..." : step === "number" ? "Seguinte" : "Entrar"}
          />
        </div>
        <p className="mt-6 text-center text-sm text-muted-foreground">
          Sessão termina automaticamente após 5 minutos sem atividade.
        </p>
      </div>
    </div>
  );
}
