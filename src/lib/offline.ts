import { useCallback, useEffect, useState } from "react";
import { registerExits, type ExitInput } from "@/lib/stock.functions";
import { recordCleaning, recordTemperature } from "@/lib/haccp.functions";

/**
 * Fila local (offline) de registos feitos sem rede.
 * Guardada em localStorage e enviada assim que houver ligação.
 *
 * Regras:
 *  - Cada operação tem um id gerado no aparelho, enviado como `clientOpId`;
 *    o servidor ignora reenvios da mesma operação (sem duplicados).
 *  - Cada operação pertence a quem a fez (`staffId`) e só é enviada na
 *    sessão dessa pessoa — num aparelho partilhado, se a sessão terminar
 *    por inatividade, os registos não passam para o nome de outra pessoa.
 */

const KEY = "stocks.offline.queue.v1";
/** Registos que o servidor recusou ao sincronizar (ex.: stock insuficiente) — mostrados a quem os fez. */
const REJECTED_KEY = "stocks.offline.rejected.v1";

export type RejectedOp = {
  id: string;
  label: string;
  error: string;
  createdAt: string;
  staffId: string | null;
};

function listRejected(): RejectedOp[] {
  if (typeof window === "undefined") return [];
  try {
    return JSON.parse(window.localStorage.getItem(REJECTED_KEY) || "[]") as RejectedOp[];
  } catch {
    return [];
  }
}

function writeRejected(items: RejectedOp[]) {
  try {
    window.localStorage.setItem(REJECTED_KEY, JSON.stringify(items.slice(-50)));
  } catch {
    /* ignorar */
  }
  emit();
}

export function dismissRejected(id: string) {
  writeRejected(listRejected().filter((r) => r.id !== id));
}

type ExitPayload = Omit<ExitInput, "clientOpId">;
type TemperaturePayload = { equipmentId: string; temperature: number; note?: string | null };
type CleaningPayload = { taskIds: string[]; zoneId?: string | null; note?: string | null };

type OpBody =
  | { kind: "exit"; label: string; payload: ExitPayload }
  | { kind: "temperature"; label: string; payload: TemperaturePayload }
  | { kind: "cleaning"; label: string; payload: CleaningPayload };

/** `staffId: null` só existe em registos guardados antes desta versão. */
export type PendingOp = OpBody & { id: string; createdAt: string; staffId: string | null };

export type NewOp = OpBody & { staffId: string };

type Listener = () => void;
const listeners = new Set<Listener>();

function emit() {
  listeners.forEach((l) => l());
}

export function listPending(): PendingOp[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(KEY);
    const ops = raw ? (JSON.parse(raw) as Array<PendingOp & { staffId?: string | null }>) : [];
    return ops.map((o) => ({ ...o, staffId: o.staffId ?? null }));
  } catch {
    return [];
  }
}

/** Grava a fila. Devolve false se o aparelho não deixou guardar (memória cheia, modo privado…). */
function write(ops: PendingOp[]): boolean {
  let ok = true;
  try {
    window.localStorage.setItem(KEY, JSON.stringify(ops));
  } catch (e) {
    console.error("Fila offline: não foi possível guardar", e);
    ok = false;
  }
  emit();
  return ok;
}

export class OfflineStorageError extends Error {
  constructor() {
    super(
      "Sem rede e sem espaço neste aparelho para guardar o registo. Não foi registado: tente de novo quando houver rede.",
    );
    this.name = "OfflineStorageError";
  }
}

function enqueue(op: PendingOp) {
  // M19: se não ficar guardado, o registo não pode desaparecer em silêncio.
  if (!write([...listPending().filter((o) => o.id !== op.id), op])) throw new OfflineStorageError();
}

function removeOp(id: string) {
  write(listPending().filter((o) => o.id !== id));
}

/** Pode ser enviada nesta sessão? */
function belongsTo(op: PendingOp, staffId: string) {
  return op.staffId === null || op.staffId === staffId;
}

async function send(op: PendingOp) {
  if (op.kind === "exit") return registerExits({ data: { ...op.payload, clientOpId: op.id } });
  if (op.kind === "temperature")
    return recordTemperature({ data: { ...op.payload, clientOpId: op.id } });
  return recordCleaning({ data: { ...op.payload, clientOpId: op.id } });
}

/**
 * Erro de rede (vale a pena voltar a tentar) vs. erro do servidor (descartar e mostrar).
 * M19: decide-se pelo tipo do erro e não pelo texto: quando o pedido não chega ao servidor,
 * o fetch falha com TypeError; os erros do servidor chegam como Error com a mensagem dele.
 */
export function isNetworkError(e: unknown) {
  if (typeof navigator !== "undefined" && !navigator.onLine) return true;
  if (e instanceof TypeError) return true;
  if (
    e instanceof DOMException &&
    (e.name === "AbortError" || e.name === "TimeoutError" || e.name === "NetworkError")
  )
    return true;
  return false;
}

let syncing = false;

/** Envia o que está em fila e pertence a `staffId`. */
export async function syncPending(
  staffId: string,
): Promise<{ sent: number; failed: number; discarded: number }> {
  if (syncing) return { sent: 0, failed: 0, discarded: 0 };
  syncing = true;
  let sent = 0;
  let failed = 0;
  let discarded = 0;
  try {
    for (const op of listPending().filter((o) => belongsTo(o, staffId))) {
      try {
        await send(op);
        removeOp(op.id);
        sent++;
      } catch (e) {
        if (isNetworkError(e)) {
          failed++;
          break; // sem rede: parar e tentar mais tarde
        }
        console.error("Registo offline rejeitado", op, e);
        writeRejected([
          ...listRejected(),
          {
            id: op.id,
            label: op.label,
            error: e instanceof Error ? e.message : String(e),
            createdAt: op.createdAt,
            staffId: op.staffId,
          },
        ]);
        removeOp(op.id);
        discarded++;
      }
    }
  } finally {
    syncing = false;
  }
  return { sent, failed, discarded };
}

/**
 * Envia agora; se não houver rede, guarda localmente.
 * O id da operação é criado antes da primeira tentativa e mantido na fila,
 * para que um reenvio nunca duplique o registo.
 */
export async function submitOrQueue<R = unknown>(
  op: NewOp,
): Promise<{ queued: boolean; result?: R }> {
  const full = { ...op, id: crypto.randomUUID(), createdAt: new Date().toISOString() } as PendingOp;
  const offline = typeof navigator !== "undefined" && !navigator.onLine;
  if (offline) {
    enqueue(full);
    return { queued: true };
  }
  try {
    const result = (await send(full)) as R;
    return { queued: false, result };
  } catch (e) {
    if (isNetworkError(e)) {
      enqueue(full);
      return { queued: true };
    }
    throw e;
  }
}

/** Estado da ligação + fila pendente do funcionário atual, com sincronização automática. */
export function useOfflineQueue(staffId: string) {
  const [all, setAll] = useState<PendingOp[]>([]);
  const [rejectedAll, setRejectedAll] = useState<RejectedOp[]>([]);
  const [online, setOnline] = useState(true);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const refresh = () => {
      setAll(listPending());
      setRejectedAll(listRejected());
    };
    refresh();
    setOnline(navigator.onLine);
    listeners.add(refresh);

    const hasMine = () => listPending().some((o) => belongsTo(o, staffId));
    const goOnline = () => {
      setOnline(true);
      void syncPending(staffId);
    };
    const goOffline = () => setOnline(false);
    window.addEventListener("online", goOnline);
    window.addEventListener("offline", goOffline);
    const t = setInterval(() => {
      if (navigator.onLine && hasMine()) void syncPending(staffId);
    }, 30_000);

    if (navigator.onLine && hasMine()) void syncPending(staffId);

    return () => {
      listeners.delete(refresh);
      window.removeEventListener("online", goOnline);
      window.removeEventListener("offline", goOffline);
      clearInterval(t);
    };
  }, [staffId]);

  const syncNow = useCallback(async () => {
    setBusy(true);
    try {
      return await syncPending(staffId);
    } finally {
      setBusy(false);
    }
  }, [staffId]);

  const pending = all.filter((o) => belongsTo(o, staffId));
  /** Registos de outras pessoas neste aparelho, à espera que essas pessoas entrem. */
  const othersPending = all.length - pending.length;

  const rejected = rejectedAll.filter((r) => r.staffId === null || r.staffId === staffId);

  return { pending, othersPending, rejected, online, busy, syncNow };
}
