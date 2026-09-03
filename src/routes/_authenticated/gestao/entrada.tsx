import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { NativeSelect, PageHeader, TextField, toNum } from "@/components/app/form";
import { formatQty } from "@/components/app/exit-ui";
import { productsQuery, suppliersQuery } from "@/lib/queries";
import { registerEntry } from "@/lib/stock.functions";

export const Route = createFileRoute("/_authenticated/gestao/entrada")({
  head: () => ({ meta: [{ title: "Entrada de stock — Gestão de Stocks" }] }),
  component: EntryPage,
});

function EntryPage() {
  const products = useQuery(productsQuery());
  const suppliers = useQuery(suppliersQuery);
  const queryClient = useQueryClient();
  const submit = useServerFn(registerEntry);

  const [productId, setProductId] = useState("");
  const [unit, setUnit] = useState<"purchase" | "stock">("purchase");
  const [qty, setQty] = useState("1");
  const [price, setPrice] = useState("");
  const [supplierId, setSupplierId] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  const product = useMemo(() => products.data?.find((p) => p.id === productId), [products.data, productId]);
  const factor = product ? (unit === "purchase" ? Number(product.purchase_to_stock) || 1 : 1) : 1;
  const resultStock = toNum(qty) * factor;

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!product || toNum(qty) <= 0) return;
    setBusy(true);
    try {
      await submit({
        data: {
          productId: product.id,
          quantity: toNum(qty),
          unit,
          unitPrice: price.trim() ? toNum(price) : null,
          supplierId: supplierId || null,
          note: note.trim() || undefined,
        },
      });
      toast.success(`Entrada registada: +${formatQty(resultStock)} ${product.stock_unit} de ${product.name}`);
      await queryClient.invalidateQueries({ queryKey: ["products"] });
      await queryClient.invalidateQueries({ queryKey: ["movements"] });
      setQty("1");
      setPrice("");
      setNote("");
    } catch (err) {
      console.error(err);
      toast.error("Não foi possível registar a entrada");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <PageHeader title="Entrada de stock" description="Registo manual de entradas (stock inicial, compras sem fatura importada)." />
      <form onSubmit={onSubmit} className="max-w-xl space-y-4 rounded-2xl border bg-card p-5 shadow-sm">
        <NativeSelect
          label="Produto"
          value={productId}
          onChange={setProductId}
          placeholder="Escolha um produto…"
          options={(products.data ?? []).map((p) => ({ value: p.id, label: `${p.name} (${p.warehouse.name})` }))}
        />
        {product ? (
          <>
            <div className="grid gap-4 sm:grid-cols-2">
              <TextField label="Quantidade" value={qty} onChange={setQty} inputMode="decimal" />
              <NativeSelect
                label="Unidade"
                value={unit}
                onChange={(v) => setUnit(v as "purchase" | "stock")}
                options={[
                  { value: "purchase", label: `${product.purchase_unit} (unidade de compra)` },
                  { value: "stock", label: `${product.stock_unit} (unidade de stock)` },
                ]}
              />
            </div>
            <p className="rounded-xl bg-secondary/60 px-3 py-2 text-sm">
              Vai entrar em stock: <strong>{formatQty(resultStock)} {product.stock_unit}</strong>
              {unit === "purchase" ? ` (1 ${product.purchase_unit} = ${formatQty(Number(product.purchase_to_stock))} ${product.stock_unit})` : ""}
              . Stock após entrada: <strong>{formatQty(product.stock + resultStock)} {product.stock_unit}</strong>.
            </p>
            <div className="grid gap-4 sm:grid-cols-2">
              <TextField label={`Preço por ${unit === "purchase" ? product.purchase_unit : product.stock_unit} (€, opcional)`} value={price} onChange={setPrice} inputMode="decimal" placeholder="0,00" />
              <NativeSelect
                label="Fornecedor (opcional)"
                value={supplierId}
                onChange={setSupplierId}
                placeholder="—"
                options={(suppliers.data ?? []).filter((s) => s.active).map((s) => ({ value: s.id, label: s.name }))}
              />
            </div>
            <TextField label="Observação (opcional)" value={note} onChange={setNote} placeholder="ex.: stock inicial contado em 1/9" />
            <Button type="submit" className="h-12 w-full text-base" disabled={busy || toNum(qty) <= 0}>
              {busy ? "A registar…" : "Registar entrada"}
            </Button>
          </>
        ) : null}
      </form>
    </div>
  );
}
