import { ShieldCheck, AlertTriangle } from "lucide-react";
import { NativeSelect, TextField, toNum } from "@/components/app/form";
import { REFRIGERATED_MAX_TEMP, type Finding, NC_TYPE_LABEL } from "@/lib/haccp";
import { cn } from "@/lib/utils";

export type HaccpFormState = {
  temperature: string;
  /** true = não há informação de temperatura (ex.: compra direta com transporte próprio). */
  tempUnknown: boolean;
  packaging: "boa" | "danificada";
  correctiveAction: string;
  signed: boolean;
};

export const emptyHaccp = (): HaccpFormState => ({ temperature: "", tempUnknown: false, packaging: "boa", correctiveAction: "", signed: false });

export function haccpToInput(state: HaccpFormState, signerName: string) {
  return {
    transportTemperature: state.tempUnknown ? null : state.temperature.trim() ? toNum(state.temperature) : null,
    temperatureUnknown: state.tempUnknown,
    packagingStatus: state.packaging,
    correctiveAction: state.correctiveAction.trim() || null,
    signedByName: signerName,
  };
}

export function HaccpBlock({
  state,
  onChange,
  refrigerated,
  findings,
  signerName,
  disabled,
}: {
  state: HaccpFormState;
  onChange: (s: HaccpFormState) => void;
  refrigerated: boolean;
  findings: Finding[];
  signerName: string;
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
            placeholder={refrigerated ? `≤ ${REFRIGERATED_MAX_TEMP}` : "opcional"}
            hint={refrigerated ? `Produto refrigerado: limite ${REFRIGERATED_MAX_TEMP}°C` : undefined}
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

      <label
        className={cn(
          "flex cursor-pointer items-center gap-3 rounded-xl border bg-background p-3",
          state.signed ? "border-primary" : "border-input",
        )}
      >
        <input
          type="checkbox"
          checked={state.signed}
          onChange={(e) => set({ signed: e.target.checked })}
          className="size-6 accent-primary"
        />
        <span className="text-sm">
          <strong>Assinatura digital:</strong> eu, {signerName}, confirmo que verifiquei esta receção.
        </span>
      </label>
    </fieldset>
  );
}
