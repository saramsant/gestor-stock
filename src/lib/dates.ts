/**
 * Datas no fuso de Lisboa (o do lar), independentemente do fuso do aparelho ou do servidor
 * (a Cloudflare corre em UTC). Os períodos dos relatórios são [início do dia «de», início do dia
 * a seguir a «até»), para incluir o dia inteiro mesmo na mudança de hora.
 */
const TZ = "Europe/Lisbon";

/** Minutos que Lisboa está à frente de UTC no instante indicado (0 no inverno, 60 no verão). */
function lisbonOffsetMinutes(ts: number): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: TZ,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    })
      .formatToParts(new Date(ts))
      .map((p) => [p.type, p.value]),
  );
  const asUtc = Date.UTC(
    Number(parts["year"]),
    Number(parts["month"]) - 1,
    Number(parts["day"]),
    Number(parts["hour"]),
    Number(parts["minute"]),
    Number(parts["second"]),
  );
  return Math.round((asUtc - ts) / 60_000);
}

/** «AAAA-MM-DD» → instante (ISO, UTC) da meia-noite desse dia em Lisboa. */
export function lisbonDayStartIso(day: string): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  const guess = Date.UTC(y, m - 1, d);
  const first = guess - lisbonOffsetMinutes(guess) * 60_000;
  // Segunda passagem: acerta quando a meia-noite fica do outro lado da mudança de hora.
  return new Date(guess - lisbonOffsetMinutes(first) * 60_000).toISOString();
}

/** «AAAA-MM-DD» do dia seguinte. */
export function nextDay(day: string): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}

/** Fim exclusivo do dia «até» (início do dia seguinte em Lisboa), para usar com «<». */
export function lisbonDayEndExclusiveIso(day: string): string {
  return lisbonDayStartIso(nextDay(day));
}

/** Hoje em Lisboa, «AAAA-MM-DD». */
export function todayLisbon(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}
