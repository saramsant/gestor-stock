import { Delete } from "lucide-react";
import { cn } from "@/lib/utils";

export function NumPad({
  onDigit,
  onBackspace,
  onSubmit,
  disabled,
  submitLabel = "Entrar",
  canSubmit,
}: {
  onDigit: (d: string) => void;
  onBackspace: () => void;
  onSubmit: () => void;
  disabled?: boolean;
  submitLabel?: string;
  canSubmit: boolean;
}) {
  const keys = ["1", "2", "3", "4", "5", "6", "7", "8", "9"];
  const base =
    "flex h-16 items-center justify-center rounded-2xl text-2xl font-bold transition active:scale-95 disabled:opacity-40 select-none";
  return (
    <div className="grid grid-cols-3 gap-3">
      {keys.map((k) => (
        <button
          key={k}
          type="button"
          disabled={disabled}
          onClick={() => onDigit(k)}
          className={cn(base, "bg-card border shadow-sm hover:bg-secondary")}
        >
          {k}
        </button>
      ))}
      <button
        type="button"
        disabled={disabled}
        onClick={onBackspace}
        aria-label="Apagar"
        className={cn(base, "bg-secondary text-muted-foreground hover:bg-secondary/70")}
      >
        <Delete className="size-7" />
      </button>
      <button
        type="button"
        disabled={disabled}
        onClick={() => onDigit("0")}
        className={cn(base, "bg-card border shadow-sm hover:bg-secondary")}
      >
        0
      </button>
      <button
        type="button"
        disabled={disabled || !canSubmit}
        onClick={onSubmit}
        className={cn(base, "bg-primary text-primary-foreground text-lg hover:bg-primary/90")}
      >
        {submitLabel}
      </button>
    </div>
  );
}

export function PinDots({ length, max = 6 }: { length: number; max?: number }) {
  return (
    <div className="flex items-center justify-center gap-3" aria-label={`${length} dígitos introduzidos`}>
      {Array.from({ length: max }).map((_, i) => (
        <span
          key={i}
          className={cn(
            "size-4 rounded-full border-2 transition",
            i < length ? "border-primary bg-primary" : "border-border bg-transparent",
            i >= 4 && length < 5 && i >= length && "opacity-40",
          )}
        />
      ))}
    </div>
  );
}
