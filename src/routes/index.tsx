import { createFileRoute, redirect } from "@tanstack/react-router";
import { supabase } from "@/integrations/supabase/client";
import { meQuery } from "@/lib/queries";
import { homeFor, isSessionStale, signOutEverywhere } from "@/lib/auth-client";

export const Route = createFileRoute("/")({
  ssr: false,
  head: () => ({
    meta: [
      { title: "Gestão de Stocks do Lar" },
      { name: "description", content: "Controlo de stocks, saídas por utente e registos HACCP do lar." },
      { property: "og:title", content: "Gestão de Stocks do Lar" },
      { property: "og:description", content: "Controlo de stocks, saídas por utente e registos HACCP do lar." },
    ],
  }),
  beforeLoad: async ({ context }) => {
    const { data } = await supabase.auth.getSession();
    if (!data.session) throw redirect({ to: "/login" });
    if (isSessionStale()) {
      await signOutEverywhere(context.queryClient);
      throw redirect({ to: "/login" });
    }
    const me = await context.queryClient.ensureQueryData(meQuery).catch(() => null);
    if (!me) {
      await supabase.auth.signOut();
      throw redirect({ to: "/login" });
    }
    if (me.staff.mustChangePin) throw redirect({ to: "/alterar-pin" });
    throw redirect({ to: homeFor(me.roles) });
  },
  component: () => null,
});
