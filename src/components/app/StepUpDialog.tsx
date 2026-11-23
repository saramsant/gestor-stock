import { useCallback, useEffect, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { Loader2, MessageCircle, ShieldCheck } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  confirmOwnPhone,
  requestStepUp,
  startOwnPhone,
  verifyStepUp,
  type StepUpAction,
} from "@/lib/stepup.functions";

const ACTION_LABEL: Record<StepUpAction, string> = {
  cancel_invoice: "anular a fatura",
  close_inventory: "fechar o inventário",
  staff_admin: "alterar funcionários",
  haccp_settings: "alterar os limites HACCP",
};

const RESEND_AFTER_SECONDS = 30;

type Pending = { n: number; action: StepUpAction; resolve: (id: string | null) => void };

/**
 * Confirmação por código enviado por WhatsApp, antes de uma ação sensível.
 *
 *   const { confirmWithCode, stepUpDialog } = useStepUp();
 *   const stepUpId = await confirmWithCode("cancel_invoice");  // null = cancelado
 *   ...render {stepUpDialog}
 */
export function useStepUp() {
  const [pending, setPending] = useState<Pending | null>(null);
  const counter = useRef(0);

  const confirmWithCode = useCallback(
    (action: StepUpAction) =>
      new Promise<string | null>((resolve) =>
        setPending({ n: ++counter.current, action, resolve }),
      ),
    [],
  );

  const finish = (id: string | null) => {
    pending?.resolve(id);
    setPending(null);
  };

  const stepUpDialog = pending ? (
    <StepUpDialog key={pending.n} action={pending.action} onDone={finish} />
  ) : null;
  return { confirmWithCode, stepUpDialog };
}

function StepUpDialog({
  action,
  onDone,
}: {
  action: StepUpAction;
  onDone: (id: string | null) => void;
}) {
  const request = useServerFn(requestStepUp);
  const verify = useServerFn(verifyStepUp);
  const [challenge, setChallenge] = useState<{
    id: string;
    sentTo: string;
    expiresAt: number;
    sentAt: number;
  } | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now());
  const started = useRef(false);

  const send = useCallback(async () => {
    setBusy(true);
    setError(null);
    setCode("");
    try {
      const r = await request({ data: { action } });
      const t = Date.now();
      setChallenge({
        id: r.challengeId,
        sentTo: r.sentTo,
        expiresAt: t + r.expiresInSeconds * 1000,
        sentAt: t,
      });
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : "Não foi possível enviar o código");
    } finally {
      setBusy(false);
    }
  }, [action, request]);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void send();
  }, [send]);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  const remaining = challenge ? Math.max(0, Math.ceil((challenge.expiresAt - now) / 1000)) : 0;
  const canResend = !busy && (!challenge || now - challenge.sentAt >= RESEND_AFTER_SECONDS * 1000);

  const submit = async () => {
    if (!challenge || !/^\d{6}$/.test(code)) return;
    setBusy(true);
    setError(null);
    try {
      const r = await verify({ data: { challengeId: challenge.id, code } });
      if (r.ok) onDone(challenge.id);
      else {
        setError(r.error);
        setCode("");
      }
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : "Não foi possível confirmar o código");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onDone(null)}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ShieldCheck className="size-5 text-primary" /> Confirmar com código
          </DialogTitle>
          <DialogDescription>
            Para {ACTION_LABEL[action]} é preciso o código enviado para o seu WhatsApp.
          </DialogDescription>
        </DialogHeader>

        {!challenge && error && /Não tem telemóvel registado/.test(error) ? (
          <OwnPhoneForm
            onDone={() => {
              setError(null);
              void send();
            }}
          />
        ) : null}

        {challenge ? (
          <p className="flex items-center gap-2 rounded-xl bg-secondary/60 p-3 text-sm">
            <MessageCircle className="size-4 shrink-0 text-success" />
            Código enviado para <strong>{challenge.sentTo}</strong>.
            {remaining > 0
              ? ` Válido ${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, "0")}.`
              : " Expirou."}
          </p>
        ) : busy ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" /> A enviar o código…
          </p>
        ) : null}

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
          className="space-y-3"
        >
          <Input
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            placeholder="000000"
            aria-label="Código de confirmação"
            className="h-14 text-center text-3xl tracking-[0.4em]"
            disabled={!challenge || remaining === 0}
            autoFocus
          />
          {error ? <p className="text-sm text-destructive">{error}</p> : null}
          <Button
            type="submit"
            className="h-12 w-full"
            disabled={busy || !challenge || remaining === 0 || code.length !== 6}
          >
            {busy && challenge ? <Loader2 className="size-4 animate-spin" /> : null} Confirmar
          </Button>
          <div className="flex justify-between gap-2">
            <Button type="button" variant="ghost" onClick={() => onDone(null)}>
              Cancelar
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => void send()}
              disabled={!canResend}
            >
              Enviar novo código
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Registo do próprio telemóvel (M15): número + PIN → código enviado para esse número → confirmado.
 * Usado quando um responsável sem telemóvel precisa de confirmar uma ação.
 */
function OwnPhoneForm({ onDone }: { onDone: () => void }) {
  const start = useServerFn(startOwnPhone);
  const confirm = useServerFn(confirmOwnPhone);
  const [phone, setPhone] = useState("");
  const [pin, setPin] = useState("");
  const [code, setCode] = useState("");
  const [pending, setPending] = useState<{ id: string; sentTo: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const sendCode = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await start({ data: { phone, pin } });
      setPending({ id: r.challengeId, sentTo: r.sentTo });
      setPin("");
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : "Não foi possível enviar o código");
    } finally {
      setBusy(false);
    }
  };

  const confirmCode = async () => {
    if (!pending) return;
    setBusy(true);
    setError(null);
    try {
      const r = await confirm({ data: { challengeId: pending.id, code } });
      if (r.ok) onDone();
      else setError(r.error);
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : "Não foi possível confirmar o código");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3 rounded-xl border p-3" data-testid="own-phone">
      <p className="text-sm font-semibold">Registar o meu telemóvel (WhatsApp)</p>
      {!pending ? (
        <>
          <Input
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            inputMode="numeric"
            placeholder="912 345 678"
            aria-label="O meu telemóvel"
          />
          <Input
            value={pin}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 6))}
            type="password"
            inputMode="numeric"
            placeholder="O meu PIN"
            aria-label="O meu PIN"
          />
          <Button
            type="button"
            className="h-11 w-full"
            onClick={sendCode}
            disabled={busy || !phone.trim() || pin.length !== 6}
          >
            Enviar código para este número
          </Button>
        </>
      ) : (
        <>
          <p className="text-sm">
            Código enviado para <strong>{pending.sentTo}</strong>.
          </p>
          <Input
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
            inputMode="numeric"
            placeholder="000000"
            aria-label="Código recebido no telemóvel novo"
          />
          <Button
            type="button"
            className="h-11 w-full"
            onClick={confirmCode}
            disabled={busy || code.length !== 6}
          >
            Confirmar telemóvel
          </Button>
        </>
      )}
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
    </div>
  );
}
