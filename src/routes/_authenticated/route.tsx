import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import { supabase } from "@/integrations/supabase/client";
import { meQuery } from "@/lib/queries";
import { useIdleLogout } from "@/components/app/AppShell";
import { isSessionStale, signOutEverywhere, type Me } from "@/lib/auth-client";

export const Route = createFileRoute("/_authenticated")({
  ssr: false,
  beforeLoad: async ({ context, location }) => {
    // Sessão antiga num aparelho partilhado (browser fechado e reaberto): terminar.
    if (isSessionStale()) {
      await signOutEverywhere(context.queryClient);
      throw redirect({ to: "/login" });
    }
    const { data, error } = await supabase.auth.getUser();
    if (error || !data.user) throw redirect({ to: "/login" });

    const me = (await context.queryClient.ensureQueryData(meQuery).catch(() => null)) as Me | null;
    if (!me) {
      await supabase.auth.signOut();
      throw redirect({ to: "/login" });
    }
    if (me.staff.mustChangePin && location.pathname !== "/alterar-pin") {
      throw redirect({ to: "/alterar-pin" });
    }
    return { user: data.user, me };
  },
  component: AuthenticatedLayout,
});

function AuthenticatedLayout() {
  useIdleLogout(true);
  return <Outlet />;
}
