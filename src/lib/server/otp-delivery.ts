/**
 * Entrega dos códigos de confirmação. Só corre no servidor.
 *
 * Canal WhatsApp (WhatsApp Business Platform / Cloud API da Meta), com um
 * modelo de mensagem da categoria «Autenticação» aprovado na conta:
 *  - WHATSAPP_TOKEN            token de acesso (utilizador de sistema)
 *  - WHATSAPP_PHONE_NUMBER_ID  id do número de envio
 *  - WHATSAPP_TEMPLATE         nome do modelo (por omissão «codigo_verificacao»)
 *  - WHATSAPP_TEMPLATE_LANG    idioma do modelo (por omissão «pt_PT»)
 *  - WHATSAPP_API_BASE         opcional (por omissão https://graph.facebook.com/v21.0; testes)
 *
 * OTP_CHANNEL=log escreve o código nos registos do servidor — só em desenvolvimento.
 */

export class OtpDeliveryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OtpDeliveryError";
  }
}

export async function deliverOtp(
  phone: string,
  code: string,
): Promise<{ channel: "whatsapp" | "log" }> {
  const channel = process.env["OTP_CHANNEL"] || "whatsapp";

  if (channel === "log") {
    if (process.env["NODE_ENV"] === "production") {
      throw new OtpDeliveryError("OTP_CHANNEL=log não é permitido em produção");
    }
    console.info(`[código de confirmação] ${phone.slice(0, 4)}…${phone.slice(-3)}: ${code}`);
    return { channel: "log" };
  }

  const token = process.env["WHATSAPP_TOKEN"];
  const phoneNumberId = process.env["WHATSAPP_PHONE_NUMBER_ID"];
  if (!token || !phoneNumberId) {
    throw new OtpDeliveryError(
      "O envio de códigos por WhatsApp não está configurado (WHATSAPP_TOKEN / WHATSAPP_PHONE_NUMBER_ID).",
    );
  }
  const base = (process.env["WHATSAPP_API_BASE"] || "https://graph.facebook.com/v21.0").replace(
    /\/$/,
    "",
  );
  const template = process.env["WHATSAPP_TEMPLATE"] || "codigo_verificacao";
  const language = process.env["WHATSAPP_TEMPLATE_LANG"] || "pt_PT";

  let res: Response;
  try {
    res = await fetch(`${base}/${encodeURIComponent(phoneNumberId)}/messages`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        to: phone.replace(/^\+/, ""),
        type: "template",
        template: {
          name: template,
          language: { code: language },
          // Modelos de autenticação: o código vai no corpo e no botão «Copiar código».
          components: [
            { type: "body", parameters: [{ type: "text", text: code }] },
            {
              type: "button",
              sub_type: "url",
              index: "0",
              parameters: [{ type: "text", text: code }],
            },
          ],
        },
      }),
    });
  } catch (e) {
    console.error("WhatsApp: sem ligação", e);
    throw new OtpDeliveryError("Não foi possível contactar o WhatsApp. Tente novamente.");
  }
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    console.error("WhatsApp: envio recusado", res.status, detail.slice(0, 500));
    throw new OtpDeliveryError(
      `O WhatsApp recusou o envio do código (${res.status}). Confirme o número de telemóvel.`,
    );
  }
  return { channel: "whatsapp" };
}
