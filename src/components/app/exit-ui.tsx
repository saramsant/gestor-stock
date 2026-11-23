import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { Check, Minus, Plus, Search, AlertTriangle, Package, ScanBarcode } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { QrScanner } from "@/components/app/QrScanner";
import { supabase } from "@/integrations/supabase/client";
import { findByBarcode, looksLikeBarcode } from "@/lib/barcode-scan";
import { cn } from "@/lib/utils";
import type { ProductWithStock } from "@/lib/queries";

/** URLs temporários (1 h) das fotos dos produtos, pedidos todos de uma vez. */
export function useProductPhotoUrls(products: Array<{ photo_path?: string | null }>) {
  const paths = useMemo(
    () => [...new Set(products.map((p) => p.photo_path).filter((x): x is string => !!x))].sort(),
    [products],
  );
  return useQuery({
    queryKey: ["product-photos", paths],
    enabled: paths.length > 0,
    staleTime: 50 * 60 * 1000,
    queryFn: async () => {
      const { data, error } = await supabase.storage.from("product-photos").createSignedUrls(paths, 3600);
      if (error) throw error;
      return new Map((data ?? []).filter((d) => d.path && d.signedUrl).map((d) => [d.path as string, d.signedUrl]));
    },
  });
}

export const WH_TONE: Record<string, { bg: string; soft: string; text: string; ring: string }> = {
  alimentar: { bg: "bg-wh-alimentar", soft: "bg-wh-alimentar-soft", text: "text-wh-alimentar", ring: "ring-wh-alimentar" },
  higiene: { bg: "bg-wh-higiene", soft: "bg-wh-higiene-soft", text: "text-wh-higiene", ring: "ring-wh-higiene" },
  limpeza: { bg: "bg-wh-limpeza", soft: "bg-wh-limpeza-soft", text: "text-wh-limpeza", ring: "ring-wh-limpeza" },
};

export function formatQty(n: number) {
  return new Intl.NumberFormat("pt-PT", { maximumFractionDigits: 2 }).format(n);
}

/** Quantidade disponível na unidade de consumo (a usada nas saídas). */
export function availableFor(product: ProductWithStock): number {
  return Math.max(0, Math.round(product.stock * (Number(product.stock_to_consumption) || 1) * 100) / 100);
}

/** A quantidade pedida (unidade de consumo) excede o stock? */
export function exceedsStock(product: ProductWithStock, qty: number): boolean {
  return qty > availableFor(product) + 0.0001;
}

export function StepHeader({ step, total, title, subtitle }: { step: number; total: number; title: string; subtitle?: string | undefined }) {
  return (
    <div className="mb-4">
      <p className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
        Passo {step} de {total}
      </p>
      <h2 className="text-2xl font-bold">{title}</h2>
      {subtitle ? <p className="text-muted-foreground">{subtitle}</p> : null}
    </div>
  );
}

export function SearchBox({
  value,
  onChange,
  placeholder,
  onEnter,
  action,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  /** Enter na caixa (os leitores de código de barras USB/Bluetooth terminam com Enter). */
  onEnter?: () => void;
  action?: React.ReactNode;
}) {
  return (
    <div className="mb-4 flex gap-2">
      <div className="relative flex-1">
        <Search className="pointer-events-none absolute left-4 top-1/2 size-5 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && onEnter) {
              e.preventDefault();
              onEnter();
            }
          }}
          placeholder={placeholder}
          className="h-14 rounded-2xl pl-12 text-lg"
          inputMode="search"
          aria-label={placeholder}
        />
      </div>
      {action}
    </div>
  );
}

export function BigTile({
  title,
  subtitle,
  badge,
  tone,
  onClick,
  selected,
  warn,
  image,
  disabled,
}: {
  title: string;
  subtitle?: string | undefined;
  badge?: string | undefined;
  tone?: string | undefined;
  onClick: () => void;
  selected?: boolean | undefined;
  warn?: boolean | undefined;
  /** Foto: URL, `null` = sem foto (mostra um ícone), `undefined` = sem coluna de foto. */
  image?: string | null | undefined;
  disabled?: boolean | undefined;
}) {
  const t = tone ? WH_TONE[tone] : undefined;
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={cn(
        "flex min-h-24 w-full items-stretch gap-3 rounded-2xl border bg-card p-4 text-left shadow-sm transition active:scale-[0.98] hover:border-foreground/30",
        selected && "ring-2 ring-primary border-primary",
        disabled && "cursor-not-allowed opacity-50 active:scale-100 hover:border-border",
      )}
    >
      {image !== undefined ? (
        <span className={cn("flex size-20 shrink-0 items-center justify-center overflow-hidden rounded-xl", t ? t.soft : "bg-secondary")}>
          {image ? (
            <img src={image} alt="" loading="lazy" className="size-full object-cover" />
          ) : (
            <Package className={cn("size-8 opacity-60", t?.text)} />
          )}
        </span>
      ) : null}
      <span className="flex min-w-0 flex-1 flex-col justify-between gap-2">
      <div className="flex w-full items-start justify-between gap-2">
        <span className="text-lg font-bold leading-tight">{title}</span>
        {selected ? <Check className="size-6 shrink-0 text-primary" /> : null}
      </div>
      <div className="flex w-full items-center justify-between gap-2">
        {subtitle ? <span className="text-sm text-muted-foreground">{subtitle}</span> : <span />}
        {badge ? (
          <span
            className={cn(
              "rounded-full px-2.5 py-0.5 text-sm font-semibold",
              warn ? "bg-warning/30 text-warning-foreground" : t ? cn(t.soft, t.text) : "bg-secondary",
            )}
          >
            {warn ? <AlertTriangle className="mr-1 inline size-3.5" /> : null}
            {badge}
          </span>
        ) : null}
      </div>
      </span>
    </button>
  );
}

export function ProductGrid({
  products,
  onPick,
  selectedIds,
  tone,
}: {
  products: ProductWithStock[];
  onPick: (p: ProductWithStock) => void;
  selectedIds?: Set<string> | undefined;
  tone: string;
}) {
  const [q, setQ] = useState("");
  const [cat, setCat] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const photos = useProductPhotoUrls(products);
  const anyPhoto = products.some((p) => p.photo_path);

  /** Produtos sem stock não podem ser escolhidos para saída. */
  const tryPick = (p: ProductWithStock) => {
    if (availableFor(p) <= 0) {
      toast.error(`${p.name} está sem stock. Fale com o responsável.`);
      return;
    }
    onPick(p);
  };

  /** Código de barras lido (câmara ou leitor): escolhe o produto. */
  const pickByBarcode = (code: string) => {
    const p = findByBarcode(products, code);
    if (p) {
      setQ("");
      tryPick(p);
    } else {
      toast.error(`O código ${code.trim()} não corresponde a nenhum produto deste armazém.`);
    }
  };

  // Leitor USB/Bluetooth sem Enter: o código completo escrito na caixa escolhe logo o produto.
  useEffect(() => {
    if (looksLikeBarcode(q) && findByBarcode(products, q)) pickByBarcode(q);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  const categories = useMemo(() => {
    const names = new Set<string>();
    products.forEach((p) => p.category?.name && names.add(p.category.name));
    return Array.from(names).sort();
  }, [products]);

  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase();
    return products.filter(
      (p) => (!cat || p.category?.name === cat) && (!s || p.name.toLowerCase().includes(s)),
    );
  }, [products, q, cat]);

  return (
    <div>
      <SearchBox
        value={q}
        onChange={setQ}
        placeholder="Procurar produto…"
        onEnter={() => looksLikeBarcode(q) && pickByBarcode(q)}
        action={
          <Button type="button" variant="outline" className="h-14 shrink-0 gap-2 rounded-2xl px-4" onClick={() => setScanning(true)} aria-label="Ler código de barras">
            <ScanBarcode className="!size-6" />
            <span className="hidden sm:inline">Código de barras</span>
          </Button>
        }
      />
      <QrScanner
        open={scanning}
        mode="barcode"
        title="Ler código de barras"
        onClose={() => setScanning(false)}
        onResult={(code) => {
          setScanning(false);
          pickByBarcode(code);
        }}
      />
      {categories.length > 1 ? (
        <div className="-mx-4 mb-4 flex gap-2 overflow-x-auto px-4 pb-1">
          <Chip active={!cat} onClick={() => setCat(null)}>
            Todos
          </Chip>
          {categories.map((c) => (
            <Chip key={c} active={cat === c} onClick={() => setCat(c)}>
              {c}
            </Chip>
          ))}
        </div>
      ) : null}
      {filtered.length === 0 ? (
        <p className="py-10 text-center text-muted-foreground">Nenhum produto encontrado.</p>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {filtered.map((p) => (
            <BigTile
              key={p.id}
              title={p.name}
              subtitle={p.category?.name ?? undefined}
              badge={availableFor(p) > 0 ? `${formatQty(p.stock)} ${p.stock_unit}` : "Sem stock"}
              warn={Number(p.min_stock) > 0 && p.stock < Number(p.min_stock)}
              tone={tone}
              selected={selectedIds?.has(p.id)}
              disabled={availableFor(p) <= 0}
              onClick={() => tryPick(p)}
              image={anyPhoto ? (p.photo_path ? (photos.data?.get(p.photo_path) ?? null) : null) : undefined}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "touch-target shrink-0 rounded-full border px-4 text-sm font-semibold transition",
        active ? "border-primary bg-primary text-primary-foreground" : "bg-card hover:bg-secondary",
      )}
    >
      {children}
    </button>
  );
}

export function QuantityStepper({
  value,
  onChange,
  unit,
  presets = [1, 2, 3, 5, 10],
  step = 1,
}: {
  value: number;
  onChange: (v: number) => void;
  unit: string;
  presets?: number[];
  step?: number;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);

  const set = (v: number) => onChange(Math.max(0, Math.round(v * 100) / 100));

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-center gap-3">
        <Button type="button" variant="outline" className="size-16 rounded-2xl" onClick={() => set(value - step)} aria-label="Menos">
          <Minus className="!size-7" />
        </Button>
        <div className="flex flex-col items-center">
          <input
            inputMode="decimal"
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              const n = Number(e.target.value.replace(",", "."));
              if (!Number.isNaN(n)) set(n);
            }}
            className="h-16 w-32 rounded-2xl border bg-card text-center text-4xl font-bold outline-none focus:ring-2 focus:ring-ring"
            aria-label="Quantidade"
          />
          <span className="mt-1 text-sm font-semibold text-muted-foreground">{unit}</span>
        </div>
        <Button type="button" variant="outline" className="size-16 rounded-2xl" onClick={() => set(value + step)} aria-label="Mais">
          <Plus className="!size-7" />
        </Button>
      </div>
      <div className="flex flex-wrap justify-center gap-2">
        {presets.map((p) => (
          <Chip key={p} active={value === p} onClick={() => set(p)}>
            {p}
          </Chip>
        ))}
      </div>
    </div>
  );
}

export function SummaryRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 border-b py-3 last:border-b-0">
      <span className="text-muted-foreground">{label}</span>
      <span className="text-right font-bold">{value}</span>
    </div>
  );
}

export function SuccessScreen({ title, detail, onDone, doneLabel = "Registar outra saída" }: { title: string; detail?: string | undefined; onDone: () => void; doneLabel?: string }) {
  useEffect(() => {
    const t = setTimeout(onDone, 4000);
    return () => clearTimeout(t);
  }, [onDone]);
  return (
    <div className="flex flex-col items-center justify-center py-16 text-center">
      <div className="mb-5 flex size-24 items-center justify-center rounded-full bg-success text-success-foreground shadow-lg">
        <Check className="size-12" strokeWidth={3} />
      </div>
      <h2 className="text-2xl font-bold">{title}</h2>
      {detail ? <p className="mt-2 max-w-sm text-muted-foreground">{detail}</p> : null}
      <Button className="mt-8 h-14 rounded-2xl px-8 text-lg" onClick={onDone}>
        {doneLabel}
      </Button>
    </div>
  );
}

/** Mostra o disponível e bloqueia (visualmente) quantidades acima do stock. */
export function StockWarning({ product, qty }: { product: ProductWithStock; qty: number }) {
  const available = availableFor(product);
  if (!exceedsStock(product, qty)) {
    return (
      <p className="text-center text-sm text-muted-foreground">
        Disponível: <strong>{formatQty(available)} {product.consumption_unit}</strong>
      </p>
    );
  }
  return (
    <div className="flex items-start gap-3 rounded-2xl bg-destructive/10 p-4 text-destructive" role="alert">
      <AlertTriangle className="mt-0.5 size-5 shrink-0" />
      <p className="text-sm">
        Só há <strong>{formatQty(available)} {product.consumption_unit}</strong> em stock. Não é possível dar saída de mais do que existe — reduza a
        quantidade. Se o stock real for maior, avise o responsável para registar a entrada ou acertar o inventário.
      </p>
    </div>
  );
}
