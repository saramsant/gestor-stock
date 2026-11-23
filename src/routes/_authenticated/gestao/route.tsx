import { createFileRoute, getRouteApi, Link, Outlet, redirect } from "@tanstack/react-router";
import {
  LayoutDashboard,
  Package,
  Truck,
  Users,
  UserCog,
  History,
  PackagePlus,
  Settings2,
  FileText,
  ShieldCheck,
  Thermometer,
  SprayCan,
  BarChart3,
  ShoppingBasket,
  ClipboardCheck,
  ScrollText,
  FileSpreadsheet,
} from "lucide-react";
import { AppShell } from "@/components/app/AppShell";
import { hasRole } from "@/lib/auth-client";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/gestao")({
  beforeLoad: ({ context }) => {
    if (!hasRole(context.me, "responsavel")) throw redirect({ to: "/inicio" });
  },
  component: ManagementLayout,
});

const authRoute = getRouteApi("/_authenticated");

const NAV = [
  { to: "/gestao", label: "Painel", icon: LayoutDashboard, exact: true },
  { to: "/gestao/produtos", label: "Produtos", icon: Package },
  { to: "/gestao/faturas", label: "Faturas", icon: FileText },
  { to: "/gestao/entrada", label: "Entrada de stock", icon: PackagePlus },
  { to: "/gestao/haccp", label: "Receção HACCP", icon: ShieldCheck },
  { to: "/gestao/temperaturas", label: "Temperaturas", icon: Thermometer },
  { to: "/gestao/limpezas", label: "Limpezas", icon: SprayCan },
  { to: "/gestao/movimentos", label: "Movimentos", icon: History },
  { to: "/gestao/inventario", label: "Inventário", icon: ClipboardCheck },
  { to: "/gestao/relatorios", label: "Relatórios", icon: BarChart3 },
  { to: "/gestao/contabilidade", label: "Compras", icon: ShoppingBasket },
  { to: "/gestao/exportacao", label: "Contabilidade", icon: FileSpreadsheet },
  { to: "/gestao/utentes", label: "Utentes", icon: Users },
  { to: "/gestao/fornecedores", label: "Fornecedores", icon: Truck },
  { to: "/gestao/funcionarios", label: "Funcionários", icon: UserCog },
  { to: "/gestao/definicoes", label: "Definições", icon: Settings2 },
  { to: "/gestao/atividade", label: "Registo de atividade", icon: ScrollText },
] as const;

function ManagementLayout() {
  const { me } = authRoute.useRouteContext();
  return (
    <AppShell me={me} title="Gestão" backTo="/inicio" wide>
      <div className="flex flex-col gap-6 lg:flex-row">
        <nav className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 lg:mx-0 lg:w-56 lg:shrink-0 lg:flex-col lg:overflow-visible lg:px-0">
          {NAV.map((item) => (
            <Link
              key={item.to}
              to={item.to}
              activeOptions={{ exact: "exact" in item && item.exact }}
              className={cn(
                "touch-target flex shrink-0 items-center gap-2 rounded-xl px-3 text-sm font-semibold text-muted-foreground transition hover:bg-secondary hover:text-foreground",
              )}
              activeProps={{ className: "bg-primary text-primary-foreground hover:bg-primary hover:text-primary-foreground" }}
            >
              <item.icon className="size-5" />
              {item.label}
            </Link>
          ))}
        </nav>
        <div className="min-w-0 flex-1">
          <Outlet />
        </div>
      </div>
    </AppShell>
  );
}
