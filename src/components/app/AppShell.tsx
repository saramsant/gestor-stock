import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, type ReactNode } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  CloudOff,
  KeyRound,
  LogOut,
  RefreshCw,
  UserRound,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  isSessionStale,
  markActivity,
  ROLE_LABELS,
  signOutEverywhere,
  type Me,
} from "@/lib/auth-client";
import { supabase } from "@/integrations/supabase/client";
import { dismissRejected, useOfflineQueue, type RejectedOp } from "@/lib/offline";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";

function OfflineBanner({ wide, staffId }: { wide?: boolean | undefined; staffId: string }) {
  const { pending, othersPending, rejected, online, busy, syncNow } = useOfflineQueue(staffId);
  const queryClient = useQueryClient();
  if (online && pending.length === 0 && othersPending === 0 && rejected.length === 0) return null;
  if (online && pending.length === 0 && othersPending === 0)
    return <RejectedBanner rejected={rejected} wide={wide} />;

  const handleSync = async () => {
    const r = await syncNow();
    if (r.sent > 0) {
      toast.success(`${r.sent} registo(s) enviado(s)`);
      queryClient.invalidateQueries();
    }
    if (r.failed > 0) toast.warning("Ainda sem ligação — tente mais tarde.");
    if (r.discarded > 0)
      toast.error(`${r.discarded} registo(s) não aceite(s) — veja o motivo no aviso no topo.`);
  };

  return (
    <div className={cn("border-b", online ? "bg-accent/15" : "bg-destructive/10")}>
      <div
        className={cn(
          "mx-auto flex min-h-12 items-center gap-3 px-4 py-2 text-sm",
          wide ? "max-w-7xl" : "max-w-3xl",
        )}
      >
        <CloudOff className="size-5 shrink-0" />
        <p className="flex-1 font-semibold">
          {online
            ? `${pending.length} registo(s) por enviar.`
            : "Sem ligação à rede. Os registos ficam guardados neste aparelho e serão enviados quando voltar a ligação."}
          {!online && pending.length > 0 ? ` (${pending.length} em espera)` : ""}
          {othersPending > 0 ? (
            <span className="block font-normal text-muted-foreground">
              {othersPending} registo(s) de outro funcionário neste aparelho: serão enviados quando
              essa pessoa entrar.
            </span>
          ) : null}
        </p>
        {online && pending.length > 0 ? (
          <Button
            size="sm"
            variant="outline"
            className="h-10 gap-2"
            onClick={handleSync}
            disabled={busy}
          >
            <RefreshCw className={cn("size-4", busy && "animate-spin")} /> Enviar agora
          </Button>
        ) : null}
      </div>
      {rejected.length ? <RejectedBanner rejected={rejected} wide={wide} /> : null}
    </div>
  );
}

/** Registos feitos sem rede que o servidor não aceitou ao enviar (ex.: stock insuficiente). */
function RejectedBanner({
  rejected,
  wide,
}: {
  rejected: RejectedOp[];
  wide?: boolean | undefined;
}) {
  return (
    <div className="border-b bg-destructive/10" role="alert">
      <div className={cn("mx-auto space-y-2 px-4 py-2 text-sm", wide ? "max-w-7xl" : "max-w-3xl")}>
        {rejected.map((r) => (
          <div key={r.id} className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 size-5 shrink-0 text-destructive" />
            <p className="flex-1">
              <strong>Registo não aceite:</strong> {r.label} ({formatDateTime(r.createdAt)}).{" "}
              {r.error} Registe de novo com a quantidade certa ou avise o responsável.
            </p>
            <Button
              size="sm"
              variant="outline"
              className="h-9"
              onClick={() => dismissRejected(r.id)}
            >
              Visto
            </Button>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Renova o token quando faltam menos de 3 minutos (e só se houver atividade). */
const REFRESH_BEFORE_MS = 3 * 60_000;

export function useIdleLogout(enabled = true) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  useEffect(() => {
    if (!enabled) return;
    let done = false;
    const logout = async () => {
      if (done) return;
      done = true;
      await signOutEverywhere(queryClient);
      navigate({ to: "/login", replace: true });
    };

    // M16: o token só é renovado com atividade (autoRefreshToken desligado em client.ts).
    // Sem uso, expira no servidor (duração curta, definida no Supabase).
    const refreshIfNeeded = async () => {
      const { data } = await supabase.auth.getSession();
      const exp = data.session?.expires_at;
      if (exp && exp * 1000 - Date.now() < REFRESH_BEFORE_MS) await supabase.auth.refreshSession();
    };

    // Atividade neste separador (limitada a uma escrita a cada 5 s).
    let lastWrite = 0;
    const onActivity = () => {
      const now = Date.now();
      if (now - lastWrite > 5_000) {
        lastWrite = now;
        markActivity(now);
        void refreshIfNeeded().catch(() => {});
      }
    };
    const events = ["pointerdown", "keydown", "touchstart", "scroll"] as const;
    events.forEach((e) => window.addEventListener(e, onActivity, { passive: true }));
    markActivity();

    // Verificação periódica e ao voltar ao separador (o aparelho pode ter adormecido).
    const check = () => {
      if (isSessionStale()) void logout();
    };
    const interval = setInterval(check, 15_000);
    const onVisible = () => document.visibilityState === "visible" && check();
    document.addEventListener("visibilitychange", onVisible);

    // Sessão terminada noutro separador.
    const { data: sub } = supabase.auth.onAuthStateChange((event) => {
      if (event === "SIGNED_OUT" && !done) {
        done = true;
        queryClient.clear();
        navigate({ to: "/login", replace: true });
      }
    });

    return () => {
      events.forEach((e) => window.removeEventListener(e, onActivity));
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisible);
      sub.subscription.unsubscribe();
    };
  }, [enabled, queryClient, navigate]);
}

export function AppShell({
  me,
  title,
  backTo,
  tone,
  children,
  wide,
}: {
  me: Me;
  title: string;
  backTo?: "/inicio" | "/gestao" | undefined;
  tone?: "alimentar" | "higiene" | "limpeza" | undefined;
  children: ReactNode;
  wide?: boolean | undefined;
}) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const showBack = backTo && pathname !== backTo;

  const handleSignOut = async () => {
    await signOutEverywhere(queryClient);
    navigate({ to: "/login", replace: true });
  };

  return (
    <div className="flex min-h-screen flex-col bg-background">
      <header
        className={cn(
          "sticky top-0 z-30 border-b bg-card/95 backdrop-blur",
          tone === "alimentar" && "border-b-4 border-b-wh-alimentar",
          tone === "higiene" && "border-b-4 border-b-wh-higiene",
          tone === "limpeza" && "border-b-4 border-b-wh-limpeza",
        )}
      >
        <div
          className={cn(
            "mx-auto flex h-16 items-center gap-3 px-4",
            wide ? "max-w-7xl" : "max-w-3xl",
          )}
        >
          {showBack ? (
            <Button
              asChild
              variant="ghost"
              size="icon"
              className="touch-target -ml-2"
              aria-label="Voltar"
            >
              <Link to={backTo}>
                <ArrowLeft className="!size-6" />
              </Link>
            </Button>
          ) : null}
          <h1 className="min-w-0 flex-1 truncate text-xl font-bold">{title}</h1>
          <div className="flex max-w-[40%] items-center gap-2 rounded-full bg-secondary px-3 py-1.5 text-sm sm:max-w-none">
            <UserRound className="size-4 shrink-0 text-muted-foreground" />
            <span className="truncate font-semibold">{me.staff.name}</span>
            {me.roles.length > 0 ? (
              <span className="hidden text-muted-foreground sm:inline">
                · {me.roles.map((r) => ROLE_LABELS[r]).join(", ")}
              </span>
            ) : null}
          </div>
          {/* B15: ligação para mudar o PIN (só com o PIN atual ou código provisório). */}
          {pathname !== "/alterar-pin" ? (
            <Button
              asChild
              variant="ghost"
              size="icon"
              className="touch-target"
              aria-label="Alterar PIN"
              title="Alterar PIN"
            >
              <Link to="/alterar-pin">
                <KeyRound className="!size-5" />
              </Link>
            </Button>
          ) : null}
          <Button variant="outline" onClick={handleSignOut} className="touch-target gap-2 px-3">
            <LogOut className="!size-5" />
            <span className="hidden sm:inline">Sair</span>
          </Button>
        </div>
      </header>
      <OfflineBanner wide={wide} staffId={me.staff.id} />
      <main className={cn("mx-auto w-full flex-1 px-4 py-5", wide ? "max-w-7xl" : "max-w-3xl")}>
        {children}
      </main>
    </div>
  );
}
