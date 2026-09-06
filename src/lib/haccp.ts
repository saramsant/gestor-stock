import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";

/** Limite máximo de temperatura de transporte para produtos refrigerados (°C). */
export const REFRIGERATED_MAX_TEMP = 5;
/** Validade considerada "curta" (dias). */
export const SHORT_EXPIRY_DAYS = 30;

export const haccpSchema = z.object({
  transportTemperature: z.number().min(-50).max(80).nullable().optional(),
  /** true = não há informação de temperatura (ex.: compra direta com transporte próprio). */
  temperatureUnknown: z.boolean().default(false),
  packagingStatus: z.enum(["boa", "danificada"]).default("boa"),
  correctiveAction: z.string().trim().max(500).nullable().optional(),
  signedByName: z.string().trim().min(2).max(120),
  note: z.string().trim().max(300).nullable().optional(),
});
export type HaccpInput = z.input<typeof haccpSchema>;

export type NcType = "temperatura" | "embalagem" | "validade" | "outro";
export type Finding = { type: NcType; description: string };

export const NC_TYPE_LABEL: Record<NcType, string> = {
  temperatura: "Temperatura",
  embalagem: "Embalagem",
  validade: "Validade",
  outro: "Outro",
};

export function daysUntil(dateIso: string | null | undefined): number | null {
  if (!dateIso) return null;
  const d = new Date(dateIso + "T00:00:00");
  if (isNaN(d.getTime())) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Math.round((d.getTime() - today.getTime()) / 86_400_000);
}

/** Avalia as não conformidades de uma receção (usado no cliente para avisar e no servidor para registar). */
export function evaluateHaccp(input: {
  refrigerated: boolean;
  transportTemperature?: number | null;
  /** true = utilizador declarou que não há informação de temperatura. */
  temperatureUnknown?: boolean;
  packagingStatus: "boa" | "danificada";
  expiryDate?: string | null;
}): Finding[] {
  const findings: Finding[] = [];
  if (input.refrigerated) {
    if (input.transportTemperature == null) {
      if (!input.temperatureUnknown) {
        findings.push({ type: "temperatura", description: "Temperatura de transporte não registada em produto refrigerado" });
      }
    } else if (input.transportTemperature > REFRIGERATED_MAX_TEMP) {
      findings.push({
        type: "temperatura",
        description: `Temperatura de transporte ${input.transportTemperature}°C acima do limite (${REFRIGERATED_MAX_TEMP}°C)`,
      });
    }
  }
  if (input.packagingStatus === "danificada") {
    findings.push({ type: "embalagem", description: "Embalagem danificada na receção" });
  }
  const days = daysUntil(input.expiryDate);
  if (days != null) {
    if (days < 0) findings.push({ type: "validade", description: "Produto recebido com validade expirada" });
    else if (days < SHORT_EXPIRY_DAYS) findings.push({ type: "validade", description: `Validade curta: expira em ${days} dia(s)` });
  }
  return findings;
}

type Db = SupabaseClient<Database>;

/** Cria o registo HACCP de receção e as respetivas não conformidades. */
export async function createReception(
  supabase: Db,
  args: {
    movementId: string;
    invoiceId?: string | null;
    productId: string;
    supplierId?: string | null;
    staffId: string;
    refrigerated: boolean;
    lot?: string | null;
    expiryDate?: string | null;
    haccp: z.infer<typeof haccpSchema>;
  },
) {
  const findings = evaluateHaccp({
    refrigerated: args.refrigerated,
    transportTemperature: args.haccp.transportTemperature ?? null,
    temperatureUnknown: args.haccp.temperatureUnknown,
    packagingStatus: args.haccp.packagingStatus,
    expiryDate: args.expiryDate ?? null,
  });
  const baseNote = args.haccp.note?.trim() || null;
  const noTempNote =
    args.refrigerated && args.haccp.transportTemperature == null && args.haccp.temperatureUnknown
      ? "Sem informação de temperatura de transporte"
      : null;
  const note = [baseNote, noTempNote].filter(Boolean).join(" — ") || null;
  const { data: reception, error } = await supabase
    .from("haccp_receptions")
    .insert({
      movement_id: args.movementId,
      invoice_id: args.invoiceId ?? null,
      product_id: args.productId,
      supplier_id: args.supplierId ?? null,
      staff_id: args.staffId,
      lot: args.lot || null,
      expiry_date: args.expiryDate || null,
      transport_temperature: args.haccp.transportTemperature ?? null,
      packaging_status: args.haccp.packagingStatus,
      conform: findings.length === 0,
      corrective_action: args.haccp.correctiveAction?.trim() || null,
      signed_by_name: args.haccp.signedByName,
      note,
    })
    .select("id")
    .single();
  if (error) throw error;

  if (findings.length > 0) {
    const { error: ncError } = await supabase.from("haccp_non_conformities").insert(
      findings.map((f) => ({
        reception_id: reception.id,
        source: "rececao",
        type: f.type,
        description: f.description,
        corrective_action: args.haccp.correctiveAction?.trim() || null,
        product_id: args.productId,
        staff_id: args.staffId,
      })),
    );
    if (ncError) throw ncError;
  }
  return { receptionId: reception.id, findings };
}

export const FREQ_LABEL: Record<string, string> = { diaria: "Diária", semanal: "Semanal", mensal: "Mensal" };
