import { z } from "zod";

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
  /** Ignorado no servidor: quem assina é sempre o funcionário da sessão. */
  signedByName: z.string().trim().max(120).optional(),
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

/**
 * Avalia as não conformidades de uma receção — só para pré-visualização no ecrã.
 * As que ficam registadas são calculadas na base de dados (haccp_findings); manter iguais.
 */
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

export const FREQ_LABEL: Record<string, string> = { diaria: "Diária", semanal: "Semanal", mensal: "Mensal" };
