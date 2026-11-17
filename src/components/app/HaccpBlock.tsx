import { ShieldCheck, AlertTriangle, KeyRound } from "lucide-react";
import { NativeSelect, TextField, toNum } from "@/components/app/form";
import { REFRIGERATED_MAX_TEMP, type Finding, NC_TYPE_LABEL } from "@/lib/haccp";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

export type HaccpFormState = {
  temperature: string;
  /** true = não há informação de temperatura (ex.: compra direta com transporte próprio). */
  tempUnknown: boolean;
  packaging: "boa" | "danificada";
  correctiveAction: string;
  /** PIN do responsável que assina a receção. */
  pin: string;
};

export const emptyHaccp = (): HaccpFormState => ({ temperature: "", tempUnknown: false, packaging: "boa", correctiveAction: "", pin: "" });

/** A receção está assinada (PIN com 4 a 6 dígitos introduzido). */
export const isSigned = (state: HaccpFormState) => /^\d{4,6}$/.test(state.pin);

export function haccpToInput(state: HaccpFormState) {
  return {
    transportTemperature: state.tempUnknown ? null : state.temperature.trim() ? toNum(state.temperature) : null,
    temperatureUnknown: state.tempUnknown,
    packagingStatus: state.packaging,
    correctiveAction: state.correctiveAction.trim() || null,
    signaturePin: state.pin,
  };
}

export function HaccpBlock({
  state,
  onChange,
  refrigerated,
  findings,
  maxTemp = REFRIGERATED_MAX_TEMP,
  disabled,
}: {
  state: HaccpFormState;
  onChange: (s: HaccpFormState) => void;
  refrigerated: boolean;
  findings: Finding[];
  /** Limite de temperatura dos refrigerados (Definições). */
  maxTemp?: number;
  disabled?: boolean | undefined;
}) {
  const set = (patch: Partial<HaccpFormState>) => onChange({ ...state, ...patch });
  return (
    <fieldset className="space-y-4 rounded-2xl border-2 border-primary/30 bg-secondary/30 p-4" disabled={disabled}>
      <legend className="flex items-center gap-2 px-2 text-base font-bold">
        <ShieldCheck className="size-5 text-primary" /> Receção HACCP
      </legend>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <TextField
            label={`Temperatura de transporte (°C)${refrigerated ? " — obrigatória" : ""}`}
            value={state.temperature}
            onChange={(v) => set({ temperature: v, tempUnknown: false })}
            inputMode="decimal"
            placeholder={refrigerated ? `≤ ${maxTemp}` : "opcional"}
            hint={refrigerated ? `Produto refrigerado: limite ${maxTemp}°C` : undefined}
            disabled={state.tempUnknown}
          />
          <label className="flex cursor-pointer items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={state.tempUnknown}
              onChange={(e) => set({ tempUnknown: e.target.checked, temperature: e.target.checked ? "" : state.temperature })}
              className="size-5 accent-primary"
            />
            Sem informação de temperatura (ex.: compra direta / transporte próprio)
          </label>
        </div>
        <NativeSelect
          label="Estado da embalagem"
          value={state.packaging}
          onChange={(v) => set({ packaging: v as "boa" | "danificada" })}
          options={[
            { value: "boa", label: "Boa / íntegra" },
            { value: "danificada", label: "Danificada" },
          ]}
        />
      </div>

      {findings.length > 0 ? (
        <div className="rounded-xl border border-destructive/40 bg-destructive/10 p-3">
          <p className="flex items-center gap-2 font-bold text-destructive">
            <AlertTriangle className="size-5" /> Não conformidades detetadas
          </p>
          <ul className="mt-1 list-disc pl-6 text-sm">
            {findings.map((f, i) => (
              <li key={i}>
                <strong>{NC_TYPE_LABEL[f.type]}:</strong> {f.description}
              </li>
            ))}
          </ul>
          <div className="mt-3">
            <TextField
              label="Ação corretiva"
              value={state.correctiveAction}
              onChange={(v) => set({ correctiveAction: v })}
              placeholder="ex.: produto devolvido ao fornecedor / rejeitado"
            />
          </div>
        </div>
      ) : (
        <p className="flex items-center gap-2 rounded-xl bg-success/10 px-3 py-2 text-sm font-semibold text-success">
          <ShieldCheck className="size-4" /> Sem não conformidades
        </p>
      )}

      <div className={cn("rounded-xl border bg-background p-3", isSigned(state) ? "border-primary" : "border-input")}>
        <label htmlFor="haccp-pin" className="flex items-center gap-2 text-sm font-bold">
          <KeyRound className="size-4 text-primary" /> Assinatura: PIN do responsável que verificou a receção
        </label>
        <Input
          id="haccp-pin"
          type="password"
          inputMode="numeric"
          autoComplete="off"
          maxLength={6}
          value={state.pin}
          onChange={(e) => set({ pin: e.target.value.replace(/\D/g, "").slice(0, 6) })}
          className="mt-2 h-12 max-w-48 text-center text-2xl tracking-[0.5em]"
          placeholder="••••••"
          aria-label="PIN do responsável"
        />
        <p className="mt-1 text-xs text-muted-foreground">O registo fica assinado em nome do responsável a quem pertence o PIN.</p>
      </div>
    </fieldset>
  );
}
