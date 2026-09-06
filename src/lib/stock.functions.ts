import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { createReception, haccpSchema, type Finding } from "@/lib/haccp";

const exitSchema = z.object({
  items: z
    .array(
      z.object({
        productId: z.string().uuid(),
        quantity: z.number().positive().max(100000),
      }),
    )
    .min(1)
    .max(50),
  residentId: z.string().uuid().nullable().optional(),
  zoneId: z.string().uuid().nullable().optional(),
  note: z.string().trim().max(300).optional(),
});

export type ExitInput = z.infer<typeof exitSchema>;

/** Register one or more stock exits. Quantities are in the product's consumption unit. */
export const registerExits = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: ExitInput) => exitSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { supabase } = context;

    const { data: staff } = await supabase
      .from("staff")
      .select("id")
      .eq("auth_user_id", context.userId)
      .maybeSingle();
    if (!staff) throw new Error("Funcionário não encontrado");

    const ids = data.items.map((i) => i.productId);
    const { data: products, error: prodError } = await supabase
      .from("products")
      .select("id, warehouse_id, stock_to_consumption, consumption_unit, active")
      .in("id", ids);
    if (prodError) throw prodError;
    if (!products || products.length !== ids.length) {
      throw new Error("Produto não encontrado ou sem acesso");
    }

    const batchId = crypto.randomUUID();
    const rows = data.items.map((item) => {
      const p = products.find((x) => x.id === item.productId)!;
      const factor = Number(p.stock_to_consumption) || 1;
      return {
        product_id: p.id,
        warehouse_id: p.warehouse_id,
        type: "saida" as const,
        quantity: -(item.quantity / factor),
        input_quantity: item.quantity,
        input_unit: p.consumption_unit,
        staff_id: staff.id,
        resident_id: data.residentId ?? null,
        zone_id: data.zoneId ?? null,
        batch_id: batchId,
        note: data.note ?? null,
      };
    });

    const { error } = await supabase.from("stock_movements").insert(rows);
    if (error) throw error;

    return { ok: true as const, batchId, count: rows.length };
  });

const entrySchema = z.object({
  productId: z.string().uuid(),
  quantity: z.number().positive().max(100000),
  unit: z.enum(["purchase", "stock"]).default("purchase"),
  unitPrice: z.number().nonnegative().max(1000000).nullable().optional(),
  supplierId: z.string().uuid().nullable().optional(),
  note: z.string().trim().max(300).optional(),
  lot: z.string().trim().max(60).nullable().optional(),
  expiryDate: z.string().nullable().optional(),
  haccp: haccpSchema.nullable().optional(),
});

export type EntryInput = z.input<typeof entrySchema>;

/** Manual stock entry (responsável only, enforced by RLS). */
export const registerEntry = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: EntryInput) => entrySchema.parse(input))
  .handler(async ({ data, context }) => {
    const { supabase } = context;

    const { data: staff } = await supabase
      .from("staff")
      .select("id")
      .eq("auth_user_id", context.userId)
      .maybeSingle();
    if (!staff) throw new Error("Funcionário não encontrado");

    const { data: p, error: prodError } = await supabase
      .from("products")
      .select("id, warehouse_id, purchase_to_stock, purchase_unit, stock_unit, refrigerated, requires_lot, requires_expiry")
      .eq("id", data.productId)
      .single();
    if (prodError || !p) throw new Error("Produto não encontrado");

    if (p.requires_lot && !data.lot?.trim()) throw new Error("Este produto exige lote");
    if (p.requires_expiry && !data.expiryDate) throw new Error("Este produto exige data de validade");
    if (p.refrigerated && data.haccp?.transportTemperature == null && !data.haccp?.temperatureUnknown)
      throw new Error("Produto refrigerado exige temperatura de transporte (ou marque «sem informação»)");

    const factor = data.unit === "purchase" ? Number(p.purchase_to_stock) || 1 : 1;
    const quantityStock = data.quantity * factor;

    const { data: movement, error } = await supabase
      .from("stock_movements")
      .insert({
        product_id: p.id,
        warehouse_id: p.warehouse_id,
        type: "entrada",
        quantity: quantityStock,
        input_quantity: data.quantity,
        input_unit: data.unit === "purchase" ? p.purchase_unit : p.stock_unit,
        staff_id: staff.id,
        supplier_id: data.supplierId ?? null,
        unit_price: data.unitPrice ?? null,
        note: data.note ?? null,
        lot: data.lot?.trim() || null,
        expiry_date: data.expiryDate || null,
      })
      .select("id")
      .single();
    if (error) throw error;

    if (data.unitPrice != null && data.unit === "purchase") {
      const pricePerStockUnit = data.unitPrice / factor;
      await supabase.from("products").update({ last_price: pricePerStockUnit }).eq("id", p.id);
    }

    let findings: Finding[] = [];
    if (data.haccp) {
      const r = await createReception(supabase, {
        movementId: movement.id,
        productId: p.id,
        supplierId: data.supplierId ?? null,
        staffId: staff.id,
        refrigerated: p.refrigerated,
        lot: data.lot ?? null,
        expiryDate: data.expiryDate ?? null,
        haccp: data.haccp,
      });
      findings = r.findings;
    }

    return { ok: true as const, quantityStock, findings };
  });

const importSchema = z.object({
  rows: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(120),
        room: z.string().trim().max(30).optional().nullable(),
        wing: z.string().trim().max(60).optional().nullable(),
      }),
    )
    .min(1)
    .max(500),
});

export const importResidents = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: z.infer<typeof importSchema>) => importSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { error, data: inserted } = await context.supabase
      .from("residents")
      .insert(
        data.rows.map((r) => ({
          name: r.name,
          room: r.room || null,
          wing: r.wing || null,
        })),
      )
      .select("id");
    if (error) throw error;
    return { ok: true as const, count: inserted?.length ?? 0 };
  });
