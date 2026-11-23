import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { haccpForDb, haccpSchema, type Finding } from "@/lib/haccp";
import { isoDateSchema } from "@/lib/validation";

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
  /** Id gerado no aparelho: reenviar a mesma operação não a duplica. */
  clientOpId: z.string().uuid().optional(),
});

export type ExitInput = z.infer<typeof exitSchema>;

type ExitResult = { batchId: string; count: number; duplicate: boolean };

/**
 * Regista uma ou mais saídas (unidade de consumo), numa só transação
 * (função `register_exits`). Saídas acima do stock são recusadas.
 */
export const registerExits = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: ExitInput) => exitSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { data: res, error } = await context.supabase.rpc("register_exits", {
      _items: data.items,
      ...(data.residentId ? { _resident_id: data.residentId } : {}),
      ...(data.zoneId ? { _zone_id: data.zoneId } : {}),
      ...(data.note ? { _note: data.note } : {}),
      ...(data.clientOpId ? { _client_op_id: data.clientOpId } : {}),
    });
    if (error) throw new Error(error.message);
    return { ok: true as const, ...(res as unknown as ExitResult) };
  });

const entrySchema = z.object({
  productId: z.string().uuid(),
  quantity: z.number().positive().max(100000),
  unit: z.enum(["purchase", "stock"]).default("purchase"),
  unitPrice: z.number().nonnegative().max(1000000).nullable().optional(),
  supplierId: z.string().uuid().nullable().optional(),
  note: z.string().trim().max(300).optional(),
  lot: z.string().trim().max(60).nullable().optional(),
  expiryDate: isoDateSchema.nullable().optional(),
  haccp: haccpSchema.nullable().optional(),
  /** Id gerado no ecrã: reenviar a mesma entrada (duplo clique, falha de rede) não a duplica. */
  clientOpId: z.string().uuid().optional(),
});

export type EntryInput = z.input<typeof entrySchema>;

/** Entrada manual (responsável), com receção HACCP, numa só transação (`register_entry`). */
export const registerEntry = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: EntryInput) => entrySchema.parse(input))
  .handler(async ({ data, context }) => {
    if (!data.haccp) throw new Error("Falta a verificação HACCP da receção");
    const haccp = await haccpForDb(context.supabase, data.haccp);
    const { data: res, error } = await context.supabase.rpc("register_entry", {
      _product_id: data.productId,
      _quantity: data.quantity,
      _unit: data.unit,
      ...(data.unitPrice != null ? { _unit_price: data.unitPrice } : {}),
      ...(data.supplierId ? { _supplier_id: data.supplierId } : {}),
      ...(data.note ? { _note: data.note } : {}),
      ...(data.lot?.trim() ? { _lot: data.lot.trim() } : {}),
      ...(data.expiryDate ? { _expiry: data.expiryDate } : {}),
      _haccp: haccp,
      ...(data.clientOpId ? { _client_op_id: data.clientOpId } : {}),
    });
    if (error) throw new Error(error.message);
    const r = res as unknown as { quantityStock: number; findings: Finding[]; duplicate?: boolean };
    return {
      ok: true as const,
      quantityStock: Number(r.quantityStock),
      findings: r.findings,
      duplicate: !!r.duplicate,
    };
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

/** Chave para comparar utentes: nome e quarto, sem maiúsculas, acentos nem espaços a mais. */
const residentKey = (name: string, room: string | null | undefined) =>
  [name, room ?? ""]
    .map((v) =>
      v
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/\s+/g, " ")
        .trim(),
    )
    .join("|");

/** Importa utentes. Ignora os que já existem (mesmo nome e quarto) e as linhas repetidas no ficheiro (M20). */
export const importResidents = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: z.infer<typeof importSchema>) => importSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { data: existing, error: readError } = await context.supabase.from("residents").select("name, room");
    if (readError) throw readError;
    const seen = new Set((existing ?? []).map((r) => residentKey(r.name, r.room)));
    const rows: { name: string; room: string | null; wing: string | null }[] = [];
    for (const r of data.rows) {
      const key = residentKey(r.name, r.room);
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push({ name: r.name, room: r.room || null, wing: r.wing || null });
    }
    if (rows.length === 0) return { ok: true as const, count: 0, skipped: data.rows.length };
    const { error, data: inserted } = await context.supabase.from("residents").insert(rows).select("id");
    if (error) throw error;
    return { ok: true as const, count: inserted?.length ?? 0, skipped: data.rows.length - rows.length };
  });
