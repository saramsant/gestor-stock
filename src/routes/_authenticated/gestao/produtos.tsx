import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { Camera, Image as ImageIcon, Pencil, Plus } from "lucide-react";
import { getProductPhotoUrl, removeProductPhoto, uploadProductPhoto } from "@/lib/product-photos.functions";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Field, NativeSelect, PageHeader, TextField, toNum } from "@/components/app/form";
import { Chip, SearchBox, WH_TONE, formatQty } from "@/components/app/exit-ui";
import { categoriesQuery, productsQuery, warehousesQuery, type ProductWithStock } from "@/lib/queries";
import { formatMoney, downloadCsv } from "@/lib/format";
import { cn } from "@/lib/utils";
import { BarcodeButton } from "@/components/app/BarcodeButton";
import { shrinkImage } from "@/lib/qr-scan";

export const Route = createFileRoute("/_authenticated/gestao/produtos")({
  head: () => ({ meta: [{ title: "Produtos — Gestão de Stocks" }] }),
  component: ProductsPage,
});

type FormState = {
  id?: string;
  name: string;
  warehouse_id: string;
  category_id: string;
  purchase_unit: string;
  stock_unit: string;
  consumption_unit: string;
  purchase_to_stock: string;
  stock_to_consumption: string;
  min_stock: string;
  requires_lot: boolean;
  requires_expiry: boolean;
  refrigerated: boolean;
  last_price: string;
  vat_rate: string;
  active: boolean;
  barcode: string;
  photo_path: string | null;
};

const empty = (warehouseId: string): FormState => ({
  name: "",
  warehouse_id: warehouseId,
  category_id: "",
  purchase_unit: "caixa",
  stock_unit: "unidade",
  consumption_unit: "unidade",
  purchase_to_stock: "1",
  stock_to_consumption: "1",
  min_stock: "0",
  requires_lot: false,
  requires_expiry: false,
  refrigerated: false,
  last_price: "",
  vat_rate: "23",
  active: true,
  barcode: "",
  photo_path: null,
});

function ProductsPage() {
  const warehouses = useQuery(warehousesQuery);
  const categories = useQuery(categoriesQuery);
  const products = useQuery(productsQuery({ includeInactive: true }));
  const queryClient = useQueryClient();

  const [wh, setWh] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [form, setForm] = useState<FormState | null>(null);

  const list = useMemo(() => {
    const s = q.trim().toLowerCase();
    return (products.data ?? []).filter((p) => (!wh || p.warehouse_id === wh) && (!s || p.name.toLowerCase().includes(s)));
  }, [products.data, wh, q]);

  const save = useMutation({
    mutationFn: async (f: FormState) => {
      const payload = {
        name: f.name.trim(),
        warehouse_id: f.warehouse_id,
        category_id: f.category_id || null,
        purchase_unit: f.purchase_unit.trim() || "unidade",
        stock_unit: f.stock_unit.trim() || "unidade",
        consumption_unit: f.consumption_unit.trim() || "unidade",
        purchase_to_stock: Math.max(0.0001, toNum(f.purchase_to_stock, 1)),
        stock_to_consumption: Math.max(0.0001, toNum(f.stock_to_consumption, 1)),
        min_stock: Math.max(0, toNum(f.min_stock, 0)),
        requires_lot: f.requires_lot,
        requires_expiry: f.requires_expiry,
        refrigerated: f.refrigerated,
        last_price: f.last_price.trim() ? toNum(f.last_price) : null,
        vat_rate: Math.min(100, Math.max(0, toNum(f.vat_rate, 23))),
        active: f.active,
        barcode: f.barcode.trim() || null,
      };
      if (!payload.name) throw new Error("Indique o nome do produto");
      const res = f.id
        ? await supabase.from("products").update(payload).eq("id", f.id)
        : await supabase.from("products").insert(payload);
      if (res.error) throw res.error;
    },
    onSuccess: () => {
      toast.success("Produto guardado");
      queryClient.invalidateQueries({ queryKey: ["products"] });
      setForm(null);
    },
    onError: (e: Error) =>
      toast.error(
        /products_barcode_unique/.test(e.message) ? "Este código de barras já pertence a outro produto." : e.message || "Erro ao guardar",
      ),
  });

  const openEdit = (p: ProductWithStock) =>
    setForm({
      id: p.id,
      name: p.name,
      warehouse_id: p.warehouse_id,
      category_id: p.category_id ?? "",
      purchase_unit: p.purchase_unit,
      stock_unit: p.stock_unit,
      consumption_unit: p.consumption_unit,
      purchase_to_stock: String(p.purchase_to_stock),
      stock_to_consumption: String(p.stock_to_consumption),
      min_stock: String(p.min_stock),
      requires_lot: p.requires_lot,
      requires_expiry: p.requires_expiry,
      refrigerated: p.refrigerated,
      last_price: p.last_price == null ? "" : String(p.last_price),
      vat_rate: String(p.vat_rate ?? 23),
      active: p.active,
      barcode: p.barcode ?? "",
      photo_path: p.photo_path ?? null,
    });

  const exportCsv = () =>
    downloadCsv(
      "produtos.csv",
      ["Armazém", "Categoria", "Produto", "Stock", "Unidade stock", "Stock mínimo", "Unidade compra", "Fator compra→stock", "Unidade consumo", "Fator stock→consumo", "Último preço", "Ativo"],
      list.map((p) => [p.warehouse.name, p.category?.name ?? "", p.name, p.stock, p.stock_unit, p.min_stock, p.purchase_unit, p.purchase_to_stock, p.consumption_unit, p.stock_to_consumption, p.last_price ?? "", p.active ? "Sim" : "Não"]),
    );

  const firstWh = warehouses.data?.[0]?.id ?? "";

  return (
    <div>
      <PageHeader
        title="Produtos"
        description="Stock atual, mínimos e conversão de unidades."
        actions={
          <>
            <Button variant="outline" onClick={exportCsv} className="h-11">
              Exportar CSV
            </Button>
            <Button className="h-11" onClick={() => setForm(empty(wh ?? firstWh))}>
              <Plus className="!size-5" /> Novo produto
            </Button>
          </>
        }
      />
      <div className="mb-3 flex flex-wrap gap-2">
        <Chip active={!wh} onClick={() => setWh(null)}>
          Todos
        </Chip>
        {(warehouses.data ?? []).map((w) => (
          <Chip key={w.id} active={wh === w.id} onClick={() => setWh(w.id)}>
            {w.name}
          </Chip>
        ))}
      </div>
      <SearchBox value={q} onChange={setQ} placeholder="Procurar produto…" />

      <div className="overflow-x-auto rounded-2xl border bg-card shadow-sm">
        <table className="w-full text-sm">
          <thead className="bg-secondary/60 text-left text-xs uppercase tracking-wide text-muted-foreground">
            <tr>
              <th className="px-4 py-3">Produto</th>
              <th className="px-4 py-3">Stock</th>
              <th className="px-4 py-3">Mínimo</th>
              <th className="px-4 py-3">Conversão</th>
              <th className="px-4 py-3">Preço/un. stock</th>
              <th className="px-4 py-3"></th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {list.map((p) => {
              const low = p.stock <= Number(p.min_stock);
              return (
                <tr key={p.id} className={cn(!p.active && "opacity-50")}>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-2">
                      <span className={cn("size-2.5 shrink-0 rounded-full", WH_TONE[p.warehouse.code]?.bg)} />
                      <div>
                        <p className="font-semibold">{p.name}</p>
                        <p className="text-xs text-muted-foreground">
                          {p.category?.name ?? "Sem categoria"}
                          {p.refrigerated ? " · Refrigerado" : ""}
                          {!p.active ? " · Inativo" : ""}
                        </p>
                      </div>
                    </div>
                  </td>
                  <td className={cn("px-4 py-3 font-bold", low && "text-destructive")}>
                    {formatQty(p.stock)} {p.stock_unit}
                  </td>
                  <td className="px-4 py-3">{formatQty(Number(p.min_stock))}</td>
                  <td className="px-4 py-3 text-xs text-muted-foreground">
                    1 {p.purchase_unit} = {formatQty(Number(p.purchase_to_stock))} {p.stock_unit}
                    {Number(p.stock_to_consumption) !== 1 || p.stock_unit !== p.consumption_unit ? (
                      <>
                        <br />1 {p.stock_unit} = {formatQty(Number(p.stock_to_consumption))} {p.consumption_unit}
                      </>
                    ) : null}
                  </td>
                  <td className="px-4 py-3">{formatMoney(p.last_price == null ? null : Number(p.last_price))}</td>
                  <td className="px-2 py-3 text-right">
                    <Button variant="ghost" size="icon" className="touch-target" onClick={() => openEdit(p)} aria-label="Editar">
                      <Pencil className="!size-5" />
                    </Button>
                  </td>
                </tr>
              );
            })}
            {list.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-10 text-center text-muted-foreground">
                  Nenhum produto.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>

      <Dialog open={!!form} onOpenChange={(o) => !o && setForm(null)}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{form?.id ? "Editar produto" : "Novo produto"}</DialogTitle>
          </DialogHeader>
          {form ? (
            <form
              className="space-y-5"
              onSubmit={(e) => {
                e.preventDefault();
                save.mutate(form);
              }}
            >
              <div className="grid gap-4 sm:grid-cols-2">
                <TextField label="Nome" value={form.name} onChange={(v) => setForm({ ...form, name: v })} required className="sm:col-span-2" />
                <NativeSelect
                  label="Armazém"
                  value={form.warehouse_id}
                  onChange={(v) => setForm({ ...form, warehouse_id: v, category_id: "" })}
                  options={(warehouses.data ?? []).map((w) => ({ value: w.id, label: w.name }))}
                />
                <NativeSelect
                  label="Categoria"
                  value={form.category_id}
                  onChange={(v) => setForm({ ...form, category_id: v })}
                  placeholder="Sem categoria"
                  options={(categories.data ?? []).filter((c) => c.warehouse_id === form.warehouse_id).map((c) => ({ value: c.id, label: c.name }))}
                />
              </div>

              <fieldset className="rounded-2xl border bg-secondary/40 p-4">
                <legend className="px-1 text-sm font-bold">Unidades e conversão</legend>
                <div className="grid gap-4 sm:grid-cols-3">
                  <TextField label="Unidade de compra" hint="Como vem na fatura" value={form.purchase_unit} onChange={(v) => setForm({ ...form, purchase_unit: v })} placeholder="caixa" />
                  <TextField label="Unidade de stock" hint="Como é contado" value={form.stock_unit} onChange={(v) => setForm({ ...form, stock_unit: v })} placeholder="pacote" />
                  <TextField label="Unidade de consumo" hint="Como é dado de baixa" value={form.consumption_unit} onChange={(v) => setForm({ ...form, consumption_unit: v })} placeholder="unidade" />
                  <TextField label={`1 ${form.purchase_unit || "compra"} = quantas ${form.stock_unit || "stock"}?`} value={form.purchase_to_stock} onChange={(v) => setForm({ ...form, purchase_to_stock: v })} inputMode="decimal" />
                  <TextField label={`1 ${form.stock_unit || "stock"} = quantas ${form.consumption_unit || "consumo"}?`} value={form.stock_to_consumption} onChange={(v) => setForm({ ...form, stock_to_consumption: v })} inputMode="decimal" />
                  <TextField label={`Stock mínimo (${form.stock_unit || "stock"})`} value={form.min_stock} onChange={(v) => setForm({ ...form, min_stock: v })} inputMode="decimal" />
                </div>
                <p className="mt-3 rounded-xl bg-card px-3 py-2 text-sm">
                  <strong>Resumo:</strong> 1 {form.purchase_unit || "?"} = {formatQty(toNum(form.purchase_to_stock, 1))} {form.stock_unit || "?"} ={" "}
                  {formatQty(toNum(form.purchase_to_stock, 1) * toNum(form.stock_to_consumption, 1))} {form.consumption_unit || "?"}
                </p>
              </fieldset>

              <div className="grid gap-4 sm:grid-cols-2">
                <TextField label="Último preço por unidade de stock (€)" value={form.last_price} onChange={(v) => setForm({ ...form, last_price: v })} inputMode="decimal" placeholder="0,00" />
                <NativeSelect label="Taxa de IVA (contabilidade)" value={form.vat_rate} onChange={(v) => setForm({ ...form, vat_rate: v })} options={[{ value: "6", label: "6% (reduzida)" }, { value: "13", label: "13% (intermédia)" }, { value: "23", label: "23% (normal)" }, { value: "0", label: "0% (isento)" }]} />
                <div className="space-y-2">
                  <TextField label="Código de barras" hint="Opcional — pode ler com o leitor ou câmara" value={form.barcode} onChange={(v) => setForm({ ...form, barcode: v })} inputMode="numeric" placeholder="ex.: 5601234567890" />
                  <BarcodeButton label="Ler com a câmara" onCode={(code) => setForm({ ...form, barcode: code })} />
                </div>
                {form.id ? <PhotoField productId={form.id} photoPath={form.photo_path} onChanged={(p) => setForm({ ...form, photo_path: p })} /> : null}
                <Field label="Características">
                  <div className="flex flex-wrap gap-4 pt-2">
                    <CheckRow label="Exige lote" checked={form.requires_lot} onChange={(v) => setForm({ ...form, requires_lot: v })} />
                    <CheckRow label="Exige validade" checked={form.requires_expiry} onChange={(v) => setForm({ ...form, requires_expiry: v })} />
                    <CheckRow label="Refrigerado" checked={form.refrigerated} onChange={(v) => setForm({ ...form, refrigerated: v })} />
                    {form.id ? <CheckRow label="Ativo" checked={form.active} onChange={(v) => setForm({ ...form, active: v })} /> : null}
                  </div>
                </Field>
              </div>

              <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" className="h-11" onClick={() => setForm(null)}>
                  Cancelar
                </Button>
                <Button type="submit" className="h-11" disabled={save.isPending}>
                  {save.isPending ? "A guardar…" : "Guardar"}
                </Button>
              </div>
            </form>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function CheckRow({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  const id = `chk-${label}`;
  return (
    <div className="flex items-center gap-2">
      <Checkbox id={id} checked={checked} onCheckedChange={(v) => onChange(v === true)} />
      <Label htmlFor={id} className="text-sm">
        {label}
      </Label>
    </div>
  );
}

function fileToBase64(file: File) {
  return new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1] ?? "");
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

function PhotoField({ productId, photoPath, onChanged }: { productId: string; photoPath: string | null; onChanged: (p: string | null) => void }) {
  const queryClient = useQueryClient();
  const upload = useServerFn(uploadProductPhoto);
  const remove = useServerFn(removeProductPhoto);
  const getUrl = useServerFn(getProductPhotoUrl);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const url = useQuery({
    queryKey: ["product-photo", photoPath],
    queryFn: () => getUrl({ data: { path: photoPath! } }),
    enabled: !!photoPath,
    staleTime: 50 * 60 * 1000,
  });

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    try {
      // Fotos reduzidas (800 px) para carregarem depressa nos botões das saídas.
      const small = new File([await shrinkImage(file, 800, 0.82)], "foto.jpg", { type: "image/jpeg" });
      const r = await upload({ data: { productId, fileBase64: await fileToBase64(small), contentType: "image/jpeg" } });
      onChanged(r.path);
      queryClient.invalidateQueries({ queryKey: ["products"] });
      toast.success("Foto guardada");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Erro ao carregar a foto");
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  };

  const onRemove = async () => {
    setBusy(true);
    try {
      await remove({ data: { productId } });
      onChanged(null);
      queryClient.invalidateQueries({ queryKey: ["products"] });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Erro ao remover a foto");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Field label="Foto do produto">
      <div className="flex items-center gap-3">
        <div className="flex size-20 shrink-0 items-center justify-center overflow-hidden rounded-xl border bg-secondary/40">
          {photoPath && url.data?.url ? <img src={url.data.url} alt="Foto do produto" className="size-full object-cover" /> : <ImageIcon className="size-8 text-muted-foreground" />}
        </div>
        <div className="flex flex-col gap-2">
          <input ref={inputRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => void onFile(e.target.files?.[0])} />
          <Button type="button" variant="outline" className="h-10" disabled={busy} onClick={() => inputRef.current?.click()}>
            <Camera className="!size-4" /> {photoPath ? "Substituir" : "Tirar / escolher foto"}
          </Button>
          {photoPath ? (
            <Button type="button" variant="ghost" className="h-10 text-destructive" disabled={busy} onClick={() => void onRemove()}>
              Remover foto
            </Button>
          ) : null}
        </div>
      </div>
    </Field>
  );
}
