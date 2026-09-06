import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, type ReactNode } from "react";
import { ArrowLeft, CloudOff, LogOut, RefreshCw, UserRound } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { IDLE_TIMEOUT_MS, ROLE_LABELS, signOutEverywhere, type Me } from "@/lib/auth-client";
import { useOfflineQueue } from "@/lib/offline";
import { cn } from "@/lib/utils";

function OfflineBanner({ wide }: { wide?: boolean | undefined }) {
  const { pending, online, busy, syncNow } = useOfflineQueue();
  const queryClient = useQueryClient();
  if (online && pending.length === 0) return null;

  const handleSync = async () => {
    const r = await syncNow();
    if (r.sent > 0) {
      toast.success(`${r.sent} registo(s) enviado(s)`);
      queryClient.invalidateQueries();
    }
    if (r.failed > 0) toast.warning("Ainda sem ligação — tente mais tarde.");
    if (r.discarded > 0) toast.error(`${r.discarded} registo(s) rejeitado(s) pelo servidor`);
  };

  return (
    <div className={cn("border-b", online ? "bg-accent/15" : "bg-destructive/10")}>
      <div className={cn("mx-auto flex min-h-12 items-center gap-3 px-4 py-2 text-sm", wide ? "max-w-7xl" : "max-w-3xl")}>
        <CloudOff className="size-5 shrink-0" />
        <p className="flex-1 font-semibold">
          {online ? `${pending.length} registo(s) por enviar.` : "Sem ligação à rede. Os registos ficam guardados neste aparelho e serão enviados quando voltar a ligação."}
          {!online && pending.length > 0 ? ` (${pending.length} em espera)` : ""}
        </p>
        {online ? (
          <Button size="sm" variant="outline" className="h-10 gap-2" onClick={handleSync} disabled={busy}>
            <RefreshCw className={cn("size-4", busy && "animate-spin")} /> Enviar agora
          </Button>
        ) : null}
      </div>
    </div>
  );
}

export function useIdleLogout(enabled = true) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!enabled) return;
    const reset = () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(async () => {
        await signOutEverywhere(queryClient);
        navigate({ to: "/login", replace: true });
      }, IDLE_TIMEOUT_MS);
    };
    const events = ["pointerdown", "keydown", "touchstart", "scroll"] as const;
    events.forEach((e) => window.addEventListener(e, reset, { passive: true }));
    reset();
    return () => {
      events.forEach((e) => window.removeEventListener(e, reset));
      if (timer.current) clearTimeout(timer.current);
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
        <div className={cn("mx-auto flex h-16 items-center gap-3 px-4", wide ? "max-w-7xl" : "max-w-3xl")}>
          {showBack ? (
            <Button asChild variant="ghost" size="icon" className="touch-target -ml-2" aria-label="Voltar">
              <Link to={backTo}>
                <ArrowLeft className="!size-6" />
              </Link>
            </Button>
          ) : null}
          <h1 className="min-w-0 flex-1 truncate text-xl font-bold">{title}</h1>
          <div className="hidden items-center gap-2 rounded-full bg-secondary px-3 py-1.5 text-sm sm:flex">
            <UserRound className="size-4 text-muted-foreground" />
            <span className="font-semibold">{me.staff.name}</span>
            <span className="text-muted-foreground">· {me.roles.map((r) => ROLE_LABELS[r]).join(", ")}</span>
          </div>
          <Button variant="outline" onClick={handleSignOut} className="touch-target gap-2 px-3">
            <LogOut className="!size-5" />
            <span className="hidden sm:inline">Sair</span>
          </Button>
        </div>
      </header>
      <OfflineBanner wide={wide} />
      <main className={cn("mx-auto w-full flex-1 px-4 py-5", wide ? "max-w-7xl" : "max-w-3xl")}>{children}</main>
    </div>
  );
}
