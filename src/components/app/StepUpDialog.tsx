import { useCallback, useEffect, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { KeyRound, Loader2, ShieldCheck, Smartphone } from "lucide-react";
import QRCode from "qrcode";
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
  beginTotpEnrollment,
  confirmTotpEnrollment,
  requestStepUp,
  verifyStepUp,
  type StepUpAction,
} from "@/lib/stepup.functions";
import { formatSecret } from "@/lib/totp";

const ACTION_LABEL: Record<StepUpAction, string> = {
  cancel_invoice: "anular a fatura",
  close_inventory: "fechar o inventário",
  staff_admin: "alterar funcionários",
  haccp_settings: "alterar os limites HACCP",
};

type Pending = { n: number; action: StepUpAction; resolve: (id: string | null) => void };

/**
 * Confirmação com o código da app autenticadora (Google Authenticator), antes de uma ação sensível.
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

function CodeInput({
  value,
  onChange,
  label,
  disabled,
}: {
  value: string;
  onChange: (v: string) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <Input
      value={value}
      onChange={(e) => onChange(e.target.value.replace(/\D/g, "").slice(0, 6))}
      inputMode="numeric"
      autoComplete="one-time-code"
      maxLength={6}
      placeholder="000000"
      aria-label={label}
      className="h-14 text-center text-3xl tracking-[0.4em]"
      disabled={disabled}
      autoFocus
    />
  );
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
  const [challenge, setChallenge] = useState<{ id: string; expiresAt: number } | null>(null);
  const [needsEnrollment, setNeedsEnrollment] = useState(false);
  const [justEnrolled, setJustEnrolled] = useState(false);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now());
  const started = useRef(false);

  const open = useCallback(async () => {
    setBusy(true);
    setError(null);
    setCode("");
    try {
      const r = await request({ data: { action } });
      if (r.needsEnrollment) {
        setNeedsEnrollment(true);
        setChallenge(null);
      } else {
        setNeedsEnrollment(false);
        setChallenge({ id: r.challengeId, expiresAt: Date.now() + r.expiresInSeconds * 1000 });
      }
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : "Não foi possível pedir a confirmação");
    } finally {
      setBusy(false);
    }
  }, [action, request]);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void open();
  }, [open]);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  const expired = challenge ? now >= challenge.expiresAt : false;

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
      <DialogContent className="max-h-[95dvh] max-w-sm overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ShieldCheck className="size-5 text-primary" /> Confirmar com código
          </DialogTitle>
          <DialogDescription>
            Para {ACTION_LABEL[action]} é preciso o código de 6 dígitos da app autenticadora
            (Google Authenticator).
          </DialogDescription>
        </DialogHeader>

        {needsEnrollment ? (
          <TotpEnrollForm
            onDone={() => {
              setJustEnrolled(true);
              void open();
            }}
          />
        ) : null}

        {!needsEnrollment ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
            className="space-y-3"
          >
            {justEnrolled ? (
              <p className="rounded-xl bg-secondary/60 p-3 text-sm">
                App associada. Espere que a app mostre um <strong>código novo</strong> e escreva-o
                aqui.
              </p>
            ) : (
              <p className="flex items-center gap-2 rounded-xl bg-secondary/60 p-3 text-sm">
                <Smartphone className="size-4 shrink-0 text-primary" />
                Abra a app e escreva o código de «Gestão de Stocks».
              </p>
            )}
            <CodeInput
              value={code}
              onChange={setCode}
              label="Código de confirmação"
              disabled={!challenge || expired}
            />
            {expired ? (
              <p className="text-sm text-muted-foreground">O pedido expirou.</p>
            ) : null}
            {error ? <p className="text-sm text-destructive">{error}</p> : null}
            <Button
              type="submit"
              className="h-12 w-full"
              disabled={busy || !challenge || expired || code.length !== 6}
            >
              {busy ? <Loader2 className="size-4 animate-spin" /> : null} Confirmar
            </Button>
            <div className="flex justify-between gap-2">
              <Button type="button" variant="ghost" onClick={() => onDone(null)}>
                Cancelar
              </Button>
              {expired || (!challenge && error) ? (
                <Button type="button" variant="outline" onClick={() => void open()} disabled={busy}>
                  Tentar novamente
                </Button>
              ) : null}
            </div>
          </form>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

/**
 * Associação da app autenticadora: PIN → QR (ou segredo para escrever) → primeiro código.
 * Aparece quando um responsável ainda sem app precisa de confirmar uma ação.
 */
function TotpEnrollForm({ onDone }: { onDone: () => void }) {
  const begin = useServerFn(beginTotpEnrollment);
  const confirm = useServerFn(confirmTotpEnrollment);
  const [pin, setPin] = useState("");
  const [code, setCode] = useState("");
  const [setup, setSetup] = useState<{ secret: string; qr: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await begin({ data: { pin } });
      const qr = await QRCode.toDataURL(r.uri, { margin: 1, width: 220 });
      setSetup({ secret: r.secret, qr });
      setPin("");
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : "Não foi possível começar a associação");
    } finally {
      setBusy(false);
    }
  };

  const finish = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await confirm({ data: { code } });
      if (r.ok) onDone();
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
    <div className="space-y-3 rounded-xl border p-3" data-testid="totp-enroll">
      <p className="flex items-center gap-2 text-sm font-semibold">
        <KeyRound className="size-4 text-primary" /> Associar a app autenticadora
      </p>
      {!setup ? (
        <>
          <p className="text-sm text-muted-foreground">
            Só é preciso uma vez. Instale o <strong>Google Authenticator</strong> no seu telemóvel
            e confirme com o seu PIN.
          </p>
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
            onClick={start}
            disabled={busy || pin.length !== 6}
          >
            {busy ? <Loader2 className="size-4 animate-spin" /> : null} Continuar
          </Button>
        </>
      ) : (
        <>
          <ol className="list-decimal space-y-1 pl-5 text-sm">
            <li>
              Na app, toque em <strong>+</strong> e em <strong>Ler código QR</strong>.
            </li>
            <li>Aponte a câmara para este código.</li>
            <li>Escreva aqui o código de 6 dígitos que aparece.</li>
          </ol>
          <img
            src={setup.qr}
            alt="Código QR para a app autenticadora"
            className="mx-auto size-[220px] rounded-lg bg-white"
          />
          <details className="text-xs text-muted-foreground">
            <summary className="cursor-pointer">Não consegue ler o QR?</summary>
            <p className="mt-1">
              Na app escolha <strong>Introduzir chave de configuração</strong>, com o nome
              «Gestão de Stocks», e escreva:
            </p>
            <p className="mt-1 select-all break-all font-mono text-sm text-foreground" data-testid="totp-secret">
              {formatSecret(setup.secret)}
            </p>
          </details>
          <CodeInput value={code} onChange={setCode} label="Código da app" />
          <Button
            type="button"
            className="h-11 w-full"
            onClick={finish}
            disabled={busy || code.length !== 6}
          >
            {busy ? <Loader2 className="size-4 animate-spin" /> : null} Associar
          </Button>
        </>
      )}
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
    </div>
  );
}
