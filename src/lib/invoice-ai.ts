/**
 * Leitura de faturas (PDF ou fotografia) com o Claude, a API da Anthropic (conta da empresa).
 * Só corre no servidor.
 *
 * Variáveis de ambiente:
 *  - ANTHROPIC_API_KEY   obrigatória — chave da conta da empresa (console.anthropic.com)
 *  - INVOICE_AI_MODEL    opcional (por omissão "claude-opus-5-5")
 *  - ANTHROPIC_WORKSPACE_ID  opcional — só para chaves que não pertencem a um workspace
 *  - ANTHROPIC_BASE_URL  opcional (só para testes)
 */
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod/v4";

/** Formato exato que a resposta tem de seguir (é o que `apply_invoice_extraction` recebe). */
export const extractedInvoiceSchema = z.object({
  supplier_name: z.string().nullable(),
  supplier_nif: z.string().nullable(),
  invoice_number: z.string().nullable(),
  invoice_date: z.string().nullable().describe("Data da fatura no formato AAAA-MM-DD"),
  total_amount: z.number().nullable().describe("Total da fatura com IVA, em euros"),
  items: z.array(
    z.object({
      barcode: z.string().nullable().describe("Código de barras (EAN) do artigo, se estiver impresso na linha"),
      description: z.string(),
      quantity: z.number().nullable(),
      unit: z.string().nullable(),
      unit_price: z.number().nullable().describe("Preço unitário líquido: depois de todos os descontos, sem IVA (= total da linha ÷ quantidade)"),
      total_price: z.number().nullable().describe("Total da linha depois de descontos, sem IVA"),
      lot: z.string().nullable(),
      expiry_date: z.string().nullable().describe("Validade no formato AAAA-MM-DD"),
    }),
  ),
});
export type ExtractedInvoice = z.infer<typeof extractedInvoiceSchema>;

export type InvoiceFile = { mimeType: string; base64: string };

export class InvoiceAiError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvoiceAiError";
  }
}

const SYSTEM = `Lês faturas e guias de remessa de fornecedores de um lar de idosos em Portugal e extrais os dados para dar entrada de stock.
- O fornecedor é quem emite o documento, não o cliente (o lar). O NIF do fornecedor tem 9 dígitos.
- As linhas de produtos são o mais importante: uma linha por produto, com a descrição, a quantidade e a unidade tal como aparecem no documento (ex.: "cx", "kg", "un", "pack 6").
- Preços sem IVA. O preço unitário é o líquido, depois de todos os descontos da linha (o total da linha a dividir pela quantidade), e não o preço de tabela. Se só houver valores com IVA, retira o IVA pela taxa indicada na linha.
- Se a linha tiver o código de barras (EAN, 8 a 14 dígitos) do artigo, indica-o em "barcode".
- Não incluas como produtos linhas de portes, descontos globais, taxas, ecovalor nem totais.
- Lote e validade só quando estão escritos na linha; não os inventes.
- Usa null quando um valor não existe ou não se lê com segurança.`;

const isPdf = (mime: string) => mime === "application/pdf";

/** Lê o documento e devolve os dados no formato de `extractedInvoiceSchema`. */
export async function readInvoiceWithClaude(file: InvoiceFile): Promise<ExtractedInvoice> {
  const apiKey = process.env["ANTHROPIC_API_KEY"];
  if (!apiKey) throw new InvoiceAiError("ANTHROPIC_API_KEY não configurada no servidor");
  const baseURL = process.env["ANTHROPIC_BASE_URL"];
  // Chaves que não pertencem a um workspace precisam de indicar qual usar.
  const workspaceId = process.env["ANTHROPIC_WORKSPACE_ID"];
  const client = new Anthropic({
    apiKey,
    ...(baseURL ? { baseURL } : {}),
    ...(workspaceId ? { defaultHeaders: { "anthropic-workspace-id": workspaceId } } : {}),
    timeout: 120_000,
    maxRetries: 2,
  });

  const source: Anthropic.Beta.BetaContentBlockParam = isPdf(file.mimeType)
    ? { type: "document", source: { type: "base64", media_type: "application/pdf", data: file.base64 } }
    : {
        type: "image",
        source: {
          type: "base64",
          media_type: file.mimeType as "image/jpeg" | "image/png" | "image/webp",
          data: file.base64,
        },
      };

  try {
    const message = await client.beta.messages.parse({
      model: process.env["INVOICE_AI_MODEL"] || "claude-opus-5-5",
      max_tokens: 16000,
      // Se o modelo recusar por precaução, a API tenta outro modelo no mesmo pedido.
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "medium", format: betaZodOutputFormat(extractedInvoiceSchema) },
      system: SYSTEM,
      messages: [{ role: "user", content: [source, { type: "text", text: "Extrai os dados deste documento." }] }],
    });

    if (message.stop_reason === "refusal") throw new InvoiceAiError("O Claude não conseguiu processar este documento");
    if (message.stop_reason === "max_tokens") throw new InvoiceAiError("A fatura é demasiado longa para ler de uma vez");
    if (!message.parsed_output) throw new InvoiceAiError("Não foi possível interpretar a resposta do Claude");
    return message.parsed_output;
  } catch (e) {
    if (e instanceof InvoiceAiError) throw e;
    if (e instanceof Anthropic.AuthenticationError) throw new InvoiceAiError("A chave da API do Claude não é válida");
    if (e instanceof Anthropic.PermissionDeniedError) throw new InvoiceAiError("A conta do Claude não tem acesso a este modelo");
    if (e instanceof Anthropic.RateLimitError) throw new InvoiceAiError("Muitos pedidos ao Claude. Tente daqui a um minuto.");
    if (e instanceof Anthropic.BadRequestError) {
      console.error("Claude 400", e.message);
      throw new InvoiceAiError("O Claude não aceitou o ficheiro (verifique se o PDF abre e não tem palavra-passe)");
    }
    if (e instanceof Anthropic.APIConnectionError) throw new InvoiceAiError("Sem ligação ao Claude. Tente novamente.");
    if (e instanceof Anthropic.APIError) {
      console.error("Claude API error", e.status, e.message);
      throw new InvoiceAiError(`O serviço do Claude falhou (${e.status ?? "?"}). Tente novamente.`);
    }
    console.error("Leitura da fatura falhou", e);
    throw new InvoiceAiError("Não foi possível ler a fatura");
  }
}
