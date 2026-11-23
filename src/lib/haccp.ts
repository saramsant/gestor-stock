import { z } from "zod";

/** Limite máximo de temperatura de transporte para produtos refrigerados (°C), por omissão. */
export const REFRIGERATED_MAX_TEMP = 5;
/** Validade considerada "curta" (dias), por omissão. */
export const SHORT_EXPIRY_DAYS = 30;

/** Limites HACCP configuráveis em Definições (tabela app_settings). */
export type HaccpLimits = { refrigeratedMaxTemp: number; shortExpiryDays: number };
export const DEFAULT_HACCP_LIMITS: HaccpLimits = { refrigeratedMaxTemp: REFRIGERATED_MAX_TEMP, shortExpiryDays: SHORT_EXPIRY_DAYS };

export const haccpSchema = z.object({
  transportTemperature: z.number().min(-50).max(80).nullable().optional(),
  /** true = não há informação de temperatura (ex.: compra direta com transporte próprio). */
  temperatureUnknown: z.boolean().default(false),
  packagingStatus: z.enum(["boa", "danificada"]).default("boa"),
  correctiveAction: z.string().trim().max(500).nullable().optional(),
  /** PIN do responsável que assina a receção (validado no servidor; nunca é guardado). */
  signaturePin: z.string().trim().regex(/^\d{6}$/, "Introduza o PIN (6 dígitos) do responsável que assina"),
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
}, limits: HaccpLimits = DEFAULT_HACCP_LIMITS): Finding[] {
  const findings: Finding[] = [];
  const { refrigeratedMaxTemp, shortExpiryDays } = limits;
  if (input.refrigerated) {
    if (input.transportTemperature == null) {
      if (!input.temperatureUnknown) {
        findings.push({ type: "temperatura", description: "Temperatura de transporte não registada em produto refrigerado" });
      }
    } else if (input.transportTemperature > refrigeratedMaxTemp) {
      findings.push({
        type: "temperatura",
        description: `Temperatura de transporte ${input.transportTemperature}°C acima do limite (${refrigeratedMaxTemp}°C)`,
      });
    }
  }
  if (input.packagingStatus === "danificada") {
    findings.push({ type: "embalagem", description: "Embalagem danificada na receção" });
  }
  const days = daysUntil(input.expiryDate);
  if (days != null) {
    if (days < 0) findings.push({ type: "validade", description: "Produto recebido com validade expirada" });
    else if (days < shortExpiryDays) findings.push({ type: "validade", description: `Validade curta: expira em ${days} dia(s)` });
  }
  return findings;
}

export const FREQ_LABEL: Record<string, string> = { diaria: "Diária", semanal: "Semanal", mensal: "Mensal" };

type RpcClient = {
  rpc: (fn: "haccp_sign", args: { _pin: string }) => PromiseLike<{ data: string | null; error: { message: string } | null }>;
};

/**
 * Troca o PIN do responsável por uma assinatura de uso único (só no servidor).
 * Devolve o id da assinatura a enviar em `_haccp.signatureId`.
 */
export async function signHaccp(supabase: RpcClient, pin: string): Promise<string> {
  const { data, error } = await supabase.rpc("haccp_sign", { _pin: pin });
  if (error) throw new Error(error.message);
  if (!data) throw new Error("PIN incorreto: a receção tem de ser assinada com o PIN de um responsável.");
  return data;
}

/** Prepara o objeto HACCP para a base de dados: tira o PIN e junta a assinatura. */
export async function haccpForDb(supabase: RpcClient, haccp: z.infer<typeof haccpSchema>) {
  const { signaturePin, ...rest } = haccp;
  const signatureId = await signHaccp(supabase, signaturePin);
  return { ...rest, signatureId };
}
