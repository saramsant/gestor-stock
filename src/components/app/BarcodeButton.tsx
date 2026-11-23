import { useState } from "react";
import { ScanBarcode } from "lucide-react";
import { Button } from "@/components/ui/button";
import { QrScanner } from "@/components/app/QrScanner";
import { cn } from "@/lib/utils";

/** Botão que abre a câmara e devolve o código de barras lido. */
export function BarcodeButton({ onCode, label = "Ler código de barras", className }: { onCode: (code: string) => void; label?: string; className?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" variant="outline" className={cn("h-11 gap-2", className)} onClick={() => setOpen(true)}>
        <ScanBarcode className="!size-5" /> {label}
      </Button>
      <QrScanner
        open={open}
        mode="barcode"
        title="Ler código de barras"
        onClose={() => setOpen(false)}
        onResult={(code) => {
          setOpen(false);
          onCode(code.trim());
        }}
      />
    </>
  );
}
