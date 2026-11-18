import { NativeSelect } from "@/components/app/form";
import { UNITS } from "@/lib/units";

/** Escolha de unidade a partir da lista (mantém um valor antigo que não esteja na lista). */
export function UnitSelect({ label, value, onChange, hint }: { label: string; value: string; onChange: (v: string) => void; hint?: string }) {
  const known = UNITS.some((u) => u.value === value);
  const options = [...(value && !known ? [{ value, label: `${value} (atual)` }] : []), ...UNITS];
  return <NativeSelect label={label} value={value} onChange={onChange} options={options} {...(hint ? { hint } : {})} />;
}
