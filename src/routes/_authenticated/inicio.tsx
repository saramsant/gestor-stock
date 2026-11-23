import { createFileRoute, getRouteApi, Link } from "@tanstack/react-router";
import {
  ChefHat,
  HeartHandshake,
  SprayCan,
  Settings2,
  ChevronRight,
  Thermometer,
  ClipboardCheck,
} from "lucide-react";
import { AppShell } from "@/components/app/AppShell";
import { hasRole } from "@/lib/auth-client";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/inicio")({
  head: () => ({ meta: [{ title: "Início — Gestão de Stocks" }] }),
  component: HomePage,
});

const authRoute = getRouteApi("/_authenticated");

function HomePage() {
  const { me } = authRoute.useRouteContext();
  const isAdmin = hasRole(me, "responsavel");
  const canHigiene = isAdmin || hasRole(me, "auxiliar");
  const canCozinha = isAdmin || hasRole(me, "cozinha");

  return (
    <AppShell me={me} title="Início">
      <p className="mb-5 text-lg">
        Olá, <strong>{me.staff.name}</strong>. O que quer fazer?
      </p>
      {me.roles.length === 0 ? (
        <p
          role="status"
          className="mb-5 rounded-2xl border border-dashed p-5 text-muted-foreground"
        >
          Ainda não tem perfis atribuídos (auxiliar, cozinha ou responsável). Peça ao responsável
          para os acrescentar na sua ficha.
        </p>
      ) : null}
      <div className="grid gap-4 sm:grid-cols-2">
        {canHigiene ? (
          <HomeCard
            to="/saida"
            icon={<HeartHandshake className="size-8" />}
            title="Saída para utente"
            desc="Fraldas, cremes e consumíveis de higiene"
            tone="bg-wh-higiene"
          />
        ) : null}
        {canCozinha ? (
          <HomeCard
            to="/cozinha"
            icon={<ChefHat className="size-8" />}
            title="Saída da cozinha"
            desc="Ingredientes para confeção diária"
            tone="bg-wh-alimentar"
          />
        ) : null}
        {canHigiene ? (
          <HomeCard
            to="/limpeza"
            icon={<SprayCan className="size-8" />}
            title="Saída de limpeza"
            desc="Produtos de limpeza e desinfeção"
            tone="bg-wh-limpeza"
          />
        ) : null}
        {canCozinha ? (
          <HomeCard
            to="/temperaturas"
            icon={<Thermometer className="size-8" />}
            title="Temperaturas"
            desc="Frigoríficos, câmaras e arcas — registo diário"
            tone="bg-wh-alimentar"
          />
        ) : null}
        {me.roles.length > 0 ? (
          <HomeCard
            to="/limpezas"
            icon={<ClipboardCheck className="size-8" />}
            title="Registo de limpeza"
            desc="Marcar as tarefas de limpeza feitas por zona"
            tone="bg-wh-limpeza"
          />
        ) : null}
        {isAdmin ? (
          <HomeCard
            to="/gestao"
            icon={<Settings2 className="size-8" />}
            title="Gestão"
            desc="Produtos, stocks, utentes, funcionários e histórico"
            tone="bg-foreground"
          />
        ) : null}
      </div>
    </AppShell>
  );
}

function HomeCard({
  to,
  icon,
  title,
  desc,
  tone,
}: {
  to: "/saida" | "/cozinha" | "/limpeza" | "/gestao" | "/temperaturas" | "/limpezas";
  icon: React.ReactNode;
  title: string;
  desc: string;
  tone: string;
}) {
  return (
    <Link
      to={to}
      className="group flex items-center gap-4 rounded-3xl border bg-card p-5 shadow-sm transition hover:border-foreground/30 active:scale-[0.99]"
    >
      <span
        className={cn(
          "flex size-16 shrink-0 items-center justify-center rounded-2xl text-primary-foreground",
          tone,
        )}
      >
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-xl font-bold">{title}</span>
        <span className="block text-muted-foreground">{desc}</span>
      </span>
      <ChevronRight className="size-6 text-muted-foreground transition group-hover:translate-x-1" />
    </Link>
  );
}
