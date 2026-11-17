/**
 * Chamada direta à API do Google Gemini (sem intermediários).
 *
 * Variáveis de ambiente (só no servidor):
 *  - GEMINI_API_KEY   obrigatória — criar em https://aistudio.google.com/apikey
 *  - GEMINI_MODEL     opcional (por omissão "gemini-2.5-flash")
 *  - GEMINI_API_BASE  opcional (por omissão a API pública; útil para testes)
 */

export type GeminiPart = { mimeType: string; base64: string };

export class GeminiError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "GeminiError";
  }
}

export async function geminiJson(opts: {
  system: string;
  prompt: string;
  files: GeminiPart[];
  timeoutMs?: number;
}): Promise<unknown> {
  const apiKey = process.env["GEMINI_API_KEY"];
  if (!apiKey) throw new GeminiError("GEMINI_API_KEY não configurada no servidor");
  const model = process.env["GEMINI_MODEL"] || "gemini-2.5-flash";
  const base = (process.env["GEMINI_API_BASE"] || "https://generativelanguage.googleapis.com/v1beta").replace(/\/$/, "");

  const body = {
    systemInstruction: { parts: [{ text: opts.system }] },
    contents: [
      {
        role: "user",
        parts: [
          ...opts.files.map((f) => ({ inlineData: { mimeType: f.mimeType, data: f.base64 } })),
          { text: opts.prompt },
        ],
      },
    ],
    generationConfig: { temperature: 0.1, responseMimeType: "application/json", maxOutputTokens: 8192 },
  };

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 60_000);
  let res: Response;
  try {
    res = await fetch(`${base}/models/${encodeURIComponent(model)}:generateContent`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
  } catch (e) {
    throw new GeminiError(ctrl.signal.aborted ? "A IA demorou demasiado a responder" : `Sem ligação à IA: ${String(e)}`);
  } finally {
    clearTimeout(timer);
  }

  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    console.error("Gemini error", res.status, detail.slice(0, 500));
    throw new GeminiError(`A IA recusou o pedido (${res.status})`, res.status);
  }

  const json = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const text = (json.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? "").join("").trim();
  return parseJsonLoose(text);
}

/** Aceita JSON puro, em bloco ```json ou com texto à volta. */
export function parseJsonLoose(text: string): unknown {
  const cleaned = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "");
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start >= 0 && end > start) return JSON.parse(cleaned.slice(start, end + 1));
    throw new GeminiError("Resposta da IA não é JSON válido");
  }
}
