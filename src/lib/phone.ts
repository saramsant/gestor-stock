/**
 * Telemóveis em formato internacional (E.164), ex.: +351912345678.
 * Aceita «912 345 678», «00351 912…», «+351 912…».
 */
export function normalizePhone(input: string | null | undefined): string | null {
  let v = (input ?? "").replace(/[\s().-]/g, "");
  if (!v) return null;
  if (v.startsWith("00")) v = "+" + v.slice(2);
  if (/^9\d{8}$/.test(v)) v = "+351" + v; // telemóvel português sem indicativo
  return /^\+[1-9]\d{7,14}$/.test(v) ? v : null;
}

/** «+351 ••• ••• 678» — para mostrar para onde foi o código sem expor o número. */
export function maskPhone(phone: string): string {
  return `${phone.slice(0, 4)} ••• ••• ${phone.slice(-3)}`;
}
