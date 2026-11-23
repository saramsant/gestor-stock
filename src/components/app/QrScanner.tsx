import { useEffect, useRef, useState } from "react";
import { Camera } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { decodeQrFromImageData } from "@/lib/qr-scan";
import { createBarcodeReader } from "@/lib/barcode-scan";

/**
 * Lê um código em direto com a câmara traseira: QR (`mode="qr"`) ou código de
 * barras (`mode="barcode"`). Chama `onResult` com o primeiro código que `accept` aceitar.
 */
export function QrScanner({
  open,
  onClose,
  onResult,
  accept = () => true,
  title = "Ler código QR",
  hint,
  mode = "qr",
  rejectedText = "Este código QR não é o da AT. Procure o QR quadrado junto ao ATCUD, no fim da fatura.",
}: {
  open: boolean;
  onClose: () => void;
  onResult: (text: string) => void;
  accept?: (text: string) => boolean;
  title?: string;
  hint?: string;
  mode?: "qr" | "barcode";
  rejectedText?: string;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [rejected, setRejected] = useState(false);
  const done = useRef(false);
  const cb = useRef({ onResult, accept });
  cb.current = { onResult, accept };

  useEffect(() => {
    if (!open) return;
    done.current = false;
    setError(null);
    setRejected(false);
    let stream: MediaStream | null = null;
    let raf = 0;
    let stopped = false;
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const barcodeReader = mode === "barcode" ? createBarcodeReader() : null;

    const decode = async (): Promise<string | null> => {
      if (!ctx) return null;
      if (barcodeReader) return (await barcodeReader)(canvas);
      return decodeQrFromImageData(ctx.getImageData(0, 0, canvas.width, canvas.height));
    };

    const tick = async () => {
      if (stopped || done.current) return;
      const v = videoRef.current;
      if (v && ctx && v.readyState >= 2 && v.videoWidth > 0) {
        const scale = Math.min(1, 1280 / Math.max(v.videoWidth, v.videoHeight));
        canvas.width = Math.round(v.videoWidth * scale);
        canvas.height = Math.round(v.videoHeight * scale);
        ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
        const text = await decode().catch(() => null);
        if (stopped || done.current) return;
        if (text) {
          if (cb.current.accept(text)) {
            done.current = true;
            cb.current.onResult(text);
            return;
          }
          setRejected(true);
        }
      }
      raf = requestAnimationFrame(() => void tick());
    };

    (async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setError("Este aparelho/browser não permite usar a câmara aqui. Use «Fotografia da fatura».");
        return;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } },
          audio: false,
        });
        if (stopped) return;
        const v = videoRef.current;
        if (v) {
          v.srcObject = stream;
          await v.play().catch(() => {});
        }
        raf = requestAnimationFrame(() => void tick());
      } catch (e) {
        console.error(e);
        setError("Não foi possível abrir a câmara. Verifique as permissões do browser, ou use «Fotografia da fatura».");
      }
    })();

    return () => {
      stopped = true;
      cancelAnimationFrame(raf);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [open, mode]);

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {hint ? <DialogDescription>{hint}</DialogDescription> : null}
        </DialogHeader>
        {error ? (
          <p className="rounded-xl bg-destructive/10 p-3 text-sm text-destructive">{error}</p>
        ) : (
          <div className="relative overflow-hidden rounded-2xl bg-black">
            <video ref={videoRef} className="aspect-[4/3] w-full object-cover" playsInline muted />
            <div className={cn("pointer-events-none absolute rounded-2xl border-4 border-white/80", mode === "barcode" ? "inset-x-[10%] inset-y-[32%]" : "inset-[18%]")} />
            {!error ? (
              <p className="absolute inset-x-0 bottom-0 flex items-center justify-center gap-2 bg-black/50 p-2 text-sm text-white">
                <Camera className="size-4" /> {mode === "barcode" ? "Aponte para o código de barras" : "Aponte para o código QR da fatura"}
              </p>
            ) : null}
          </div>
        )}
        {rejected && !error ? (
          <p className="text-sm text-warning-foreground">{rejectedText}</p>
        ) : null}
        <Button type="button" variant="outline" onClick={onClose}>
          Cancelar
        </Button>
      </DialogContent>
    </Dialog>
  );
}
