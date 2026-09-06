import { useCallback, useEffect, useState } from "react";
import { registerExits, type ExitInput } from "@/lib/stock.functions";
import { recordCleaning, recordTemperature } from "@/lib/haccp.functions";

/**
 * Fila local (offline) de registos feitos sem rede.
 * Guardada em localStorage e enviada assim que houver ligação.
 */

const KEY = "stocks.offline.queue.v1";

export type PendingOp =
  | { id: string; createdAt: string; kind: "exit"; label: string; payload: ExitInput }
  | { id: string; createdAt: string; kind: "temperature"; label: string; payload: { equipmentId: string; temperature: number; note?: string | null } }
  | { id: string; createdAt: string; kind: "cleaning"; label: string; payload: { taskIds: string[]; zoneId?: string | null; note?: string | null } };

type Listener = () => void;
const listeners = new Set<Listener>();

function emit() {
  listeners.forEach((l) => l());
}

export function listPending(): PendingOp[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as PendingOp[]) : [];
  } catch {
    return [];
  }
}

function write(ops: PendingOp[]) {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(ops));
  } catch {
    /* espaço cheio — ignorar */
  }
  emit();
}

export function enqueue(op: Omit<PendingOp, "id" | "createdAt"> & { id?: string }): PendingOp {
  const full = { ...op, id: op.id ?? crypto.randomUUID(), createdAt: new Date().toISOString() } as PendingOp;
  write([...listPending(), full]);
  return full;
}

function removeOp(id: string) {
  write(listPending().filter((o) => o.id !== id));
}

async function send(op: PendingOp) {
  if (op.kind === "exit") return registerExits({ data: op.payload });
  if (op.kind === "temperature") return recordTemperature({ data: op.payload });
  return recordCleaning({ data: op.payload });
}

/** Erro de rede (vale a pena voltar a tentar) vs. erro de dados (descartar). */
function isNetworkError(e: unknown) {
  if (typeof navigator !== "undefined" && !navigator.onLine) return true;
  const msg = e instanceof Error ? e.message : String(e);
  return /fetch|network|offline|Load failed|timeout|ECONN/i.test(msg);
}

let syncing = false;

/** Tenta enviar tudo o que está em fila. Devolve quantos foram enviados e quantos falharam. */
export async function syncPending(): Promise<{ sent: number; failed: number; discarded: number }> {
  if (syncing) return { sent: 0, failed: 0, discarded: 0 };
  syncing = true;
  let sent = 0;
  let failed = 0;
  let discarded = 0;
  try {
    for (const op of listPending()) {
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
 * Devolve `queued: true` quando ficou por enviar.
 */
export async function submitOrQueue(op: Omit<PendingOp, "id" | "createdAt">): Promise<{ queued: boolean }> {
  const offline = typeof navigator !== "undefined" && !navigator.onLine;
  if (offline) {
    enqueue(op);
    return { queued: true };
  }
  try {
    await send({ ...op, id: crypto.randomUUID(), createdAt: new Date().toISOString() } as PendingOp);
    return { queued: false };
  } catch (e) {
    if (isNetworkError(e)) {
      enqueue(op);
      return { queued: true };
    }
    throw e;
  }
}

/** Estado da ligação + fila pendente, com sincronização automática. */
export function useOfflineQueue() {
  const [pending, setPending] = useState<PendingOp[]>([]);
  const [online, setOnline] = useState(true);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const refresh = () => setPending(listPending());
    refresh();
    setOnline(navigator.onLine);
    listeners.add(refresh);

    const goOnline = () => {
      setOnline(true);
      void syncPending();
    };
    const goOffline = () => setOnline(false);
    window.addEventListener("online", goOnline);
    window.addEventListener("offline", goOffline);
    const t = setInterval(() => {
      if (navigator.onLine && listPending().length > 0) void syncPending();
    }, 30_000);

    if (navigator.onLine && listPending().length > 0) void syncPending();

    return () => {
      listeners.delete(refresh);
      window.removeEventListener("online", goOnline);
      window.removeEventListener("offline", goOffline);
      clearInterval(t);
    };
  }, []);

  const syncNow = useCallback(async () => {
    setBusy(true);
    try {
      return await syncPending();
    } finally {
      setBusy(false);
    }
  }, []);

  return { pending, online, busy, syncNow };
}
