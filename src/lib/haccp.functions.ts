import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

const resolveSchema = z.object({
  id: z.string().uuid(),
  correctiveAction: z.string().trim().min(2).max(500),
});

/** Marca uma não conformidade como resolvida, registando a ação corretiva. */
export const resolveNonConformity = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: z.input<typeof resolveSchema>) => resolveSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { supabase } = context;
    const { data: staff } = await supabase.from("staff").select("id").eq("auth_user_id", context.userId).maybeSingle();
    if (!staff) throw new Error("Funcionário não encontrado");

    const { error } = await supabase
      .from("haccp_non_conformities")
      .update({ resolved_at: new Date().toISOString(), resolved_by_staff_id: staff.id, corrective_action: data.correctiveAction })
      .eq("id", data.id);
    if (error) throw error;
    return { ok: true as const };
  });
