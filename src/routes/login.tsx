import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";
import { Package } from "lucide-react";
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
      { name: "description", content: "Introduza o seu PIN para aceder à gestão de stocks do lar." },
      { property: "og:title", content: "Entrar — Gestão de Stocks do Lar" },
      { property: "og:description", content: "Introduza o seu PIN para aceder à gestão de stocks do lar." },
    ],
  }),
  component: LoginPage,
});

function LoginPage() {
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

  const submit = useCallback(async () => {
    if (pin.length !== 6 || busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await login({ data: { pin, deviceId: getDeviceId() } });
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
  }, [pin, busy, login, navigate, queryClient]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (/^\d$/.test(e.key)) setPin((p) => (p.length < 6 ? p + e.key : p));
      else if (e.key === "Backspace") setPin((p) => p.slice(0, -1));
      else if (e.key === "Enter") submit();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [submit]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4 py-8">
      <div className="w-full max-w-sm">
        <div className="mb-8 text-center">
          <div className="mx-auto mb-4 flex size-16 items-center justify-center rounded-2xl bg-primary text-primary-foreground shadow-md">
            <Package className="size-8" />
          </div>
          <h1 className="text-2xl font-bold">Gestão de Stocks</h1>
          <p className="mt-1 text-muted-foreground">Introduza o seu PIN para entrar</p>
        </div>

        <div className="rounded-3xl border bg-card p-6 shadow-sm">
          <div className="mb-6 min-h-6">
            <PinDots length={pin.length} />
          </div>
          {error ? (
            <p role="alert" className="mb-4 rounded-xl bg-destructive/10 px-3 py-2 text-center font-semibold text-destructive">
              {error}
            </p>
          ) : null}
          <NumPad
            onDigit={(d) => setPin((p) => (p.length < 6 ? p + d : p))}
            onBackspace={() => setPin((p) => p.slice(0, -1))}
            onSubmit={submit}
            disabled={busy}
            canSubmit={pin.length === 6}
            submitLabel={busy ? "..." : "Entrar"}
          />
        </div>
        <p className="mt-6 text-center text-sm text-muted-foreground">
          Sessão termina automaticamente após 5 minutos sem atividade.
        </p>
      </div>
    </div>
  );
}
