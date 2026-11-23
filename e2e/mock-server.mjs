// Simulador local da API da Anthropic (POST /v1/messages) e da Cloud API do WhatsApp
// (POST /wa/<phone_number_id>/messages). Só para testes. Porta 5398.
//   POST /control  {"reply": {...}, "mode": "ok"|"error500", "clearLog": true, "clearWa": true}
//   GET  /log      pedidos recebidos pelo «Claude»
//   GET  /wa-log   mensagens «enviadas» pelo WhatsApp (com o código)
import http from "node:http";

let mode = "ok";
let reply = {};
const log = [];
const waLog = [];
const ITEM_KEYS = [
  "barcode",
  "description",
  "quantity",
  "unit",
  "unit_price",
  "total_price",
  "lot",
  "expiry_date",
];
const TOP_KEYS = [
  "supplier_name",
  "supplier_nif",
  "invoice_number",
  "invoice_date",
  "total_amount",
];
const normalize = (r) => {
  const out = {};
  for (const k of TOP_KEYS) out[k] = r[k] ?? null;
  out.items = (r.items ?? []).map((it) =>
    Object.fromEntries(ITEM_KEYS.map((k) => [k, it[k] ?? (k === "description" ? "" : null)])),
  );
  return out;
};

http
  .createServer(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    res.setHeader("content-type", "application/json");
    if (req.url === "/control") {
      const j = JSON.parse(body || "{}");
      if (j.mode) mode = j.mode;
      if (j.reply) reply = j.reply;
      if (j.clearLog) log.length = 0;
      if (j.clearWa) waLog.length = 0;
      return res.end('"ok"');
    }
    if (req.url === "/log") return res.end(JSON.stringify(log));
    if (req.url === "/wa-log") return res.end(JSON.stringify(waLog));
    if (req.url.startsWith("/wa/")) {
      const j = JSON.parse(body);
      const comps = j.template?.components ?? [];
      waLog.push({
        path: req.url,
        to: j.to,
        template: j.template?.name,
        code: comps.find((c) => c.type === "body")?.parameters?.[0]?.text,
      });
      return res.end(
        JSON.stringify({ messaging_product: "whatsapp", messages: [{ id: "wamid.mock" }] }),
      );
    }
    if (req.url.startsWith("/v1/messages")) {
      const j = JSON.parse(body);
      log.push({ model: j.model, format: j.output_config?.format?.type ?? null });
      if (mode === "error500") {
        res.statusCode = 500;
        return res.end(
          JSON.stringify({
            type: "error",
            error: { type: "api_error", message: "simulador: erro" },
          }),
        );
      }
      return res.end(
        JSON.stringify({
          id: "msg_mock",
          type: "message",
          role: "assistant",
          model: j.model,
          content: [{ type: "text", text: JSON.stringify(normalize(reply)) }],
          stop_reason: "end_turn",
          stop_sequence: null,
          usage: { input_tokens: 1, output_tokens: 1 },
        }),
      );
    }
    res.statusCode = 404;
    res.end("{}");
  })
  .listen(5398, "127.0.0.1", () => console.log("simulador em http://127.0.0.1:5398"));
