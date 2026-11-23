import { createFileRoute, getRouteApi } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { NativeSelect, PageHeader, TextField, toNum } from "@/components/app/form";
import { formatQty } from "@/components/app/exit-ui";
import { BarcodeButton } from "@/components/app/BarcodeButton";
import { findByBarcode, looksLikeBarcode } from "@/lib/barcode-scan";
import { HaccpBlock, emptyHaccp, haccpToInput, isSigned } from "@/components/app/HaccpBlock";
import { appSettingsQuery, productsQuery, suppliersQuery } from "@/lib/queries";
import { registerEntry } from "@/lib/stock.functions";
import { DEFAULT_HACCP_LIMITS, evaluateHaccp } from "@/lib/haccp";

export const Route = createFileRoute("/_authenticated/gestao/entrada")({
  head: () => ({ meta: [{ title: "Entrada de stock — Gestão de Stocks" }] }),
  component: EntryPage,
});

const authRoute = getRouteApi("/_authenticated");

function EntryPage() {
  const { me } = authRoute.useRouteContext();
  const products = useQuery(productsQuery());
  const suppliers = useQuery(suppliersQuery);
  const queryClient = useQueryClient();
  const submit = useServerFn(registerEntry);

  const [productId, setProductId] = useState("");
  const [unit, setUnit] = useState<"purchase" | "stock">("purchase");
  const [qty, setQty] = useState("1");
  const [price, setPrice] = useState("");
  const [supplierId, setSupplierId] = useState("");
  const [lot, setLot] = useState("");
  const [expiry, setExpiry] = useState("");
  const [note, setNote] = useState("");
  const [haccp, setHaccp] = useState(emptyHaccp);
  const [busy, setBusy] = useState(false);
  /** Id desta entrada: mantém-se até ser registada, para um reenvio (duplo clique, rede) não a duplicar. */
  const opId = useRef<string>(crypto.randomUUID());
  const settings = useQuery(appSettingsQuery);
  const limits = settings.data ?? DEFAULT_HACCP_LIMITS;

  const product = useMemo(
    () => products.data?.find((p) => p.id === productId),
    [products.data, productId],
  );

  const pickByBarcode = (code: string) => {
    const p = findByBarcode(products.data ?? [], code);
    if (p) {
      setProductId(p.id);
      toast.success(`${p.name} selecionado`);
    } else
      toast.error(
        `O código ${code} não corresponde a nenhum produto. Pode associá-lo em Produtos.`,
      );
  };
  const factor = product ? (unit === "purchase" ? Number(product.purchase_to_stock) || 1 : 1) : 1;
  const resultStock = toNum(qty) * factor;

  const findings = useMemo(
    () =>
      product
        ? evaluateHaccp(
            {
              refrigerated: product.refrigerated,
              transportTemperature: haccp.tempUnknown
                ? null
                : haccp.temperature.trim()
                  ? toNum(haccp.temperature)
                  : null,
              temperatureUnknown: haccp.tempUnknown,
              packagingStatus: haccp.packaging,
              expiryDate: expiry || null,
            },
            limits,
          )
        : [],
    [product, haccp.temperature, haccp.tempUnknown, haccp.packaging, expiry, limits],
  );

  const missingLot = !!product?.requires_lot && !lot.trim();
  const missingExpiry = !!product?.requires_expiry && !expiry;
  const missingTemp = !!product?.refrigerated && !haccp.tempUnknown && !haccp.temperature.trim();
  const canSubmit =
    !!product &&
    toNum(qty) > 0 &&
    !missingLot &&
    !missingExpiry &&
    !missingTemp &&
    isSigned(haccp) &&
    !busy;

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!product || !canSubmit) return;
    setBusy(true);
    try {
      const res = await submit({
        data: {
          productId: product.id,
          quantity: toNum(qty),
          unit,
          unitPrice: price.trim() ? toNum(price) : null,
          supplierId: supplierId || null,
          note: note.trim() || undefined,
          lot: lot.trim() || null,
          expiryDate: expiry || null,
          haccp: haccpToInput(haccp),
          clientOpId: opId.current,
        },
      });
      toast.success(
        `Entrada registada: +${formatQty(resultStock)} ${product.stock_unit} de ${product.name}`,
      );
      if (res.findings.length > 0)
        toast.warning(`${res.findings.length} não conformidade(s) registada(s) em HACCP`);
      await queryClient.invalidateQueries({ queryKey: ["products"] });
      await queryClient.invalidateQueries({ queryKey: ["movements"] });
      await queryClient.invalidateQueries({ queryKey: ["haccp"] });
      setQty("1");
      setPrice("");
      setNote("");
      setLot("");
      setExpiry("");
      setHaccp(emptyHaccp());
      opId.current = crypto.randomUUID();
    } catch (err) {
      console.error(err);
      const msg =
        err instanceof Error && err.message ? err.message : "Não foi possível registar a entrada";
      if (/PIN|assinatura/i.test(msg)) setHaccp((h) => ({ ...h, pin: "" }));
      toast.error(msg);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <PageHeader
        title="Entrada de stock"
        description="Registo manual de entradas com verificação HACCP (lote, validade, temperatura, embalagem)."
      />
      <form
        onSubmit={onSubmit}
        className="max-w-xl space-y-4 rounded-2xl border bg-card p-5 shadow-sm"
      >
        <NativeSelect
          label="Produto"
          value={productId}
          onChange={setProductId}
          placeholder="Escolha um produto…"
          options={(products.data ?? []).map((p) => ({
            value: p.id,
            label: `${p.name} (${p.warehouse.name})`,
          }))}
        />
        <div className="flex flex-wrap items-center gap-2">
          <BarcodeButton onCode={pickByBarcode} />
          <input
            className="h-11 min-w-0 flex-1 rounded-md border border-input bg-background px-3 text-base"
            placeholder="ou leia com o leitor USB aqui"
            aria-label="Código de barras (leitor)"
            inputMode="numeric"
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                const v = e.currentTarget.value;
                if (looksLikeBarcode(v)) pickByBarcode(v);
                e.currentTarget.value = "";
              }
            }}
          />
        </div>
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
              Vai entrar em stock:{" "}
              <strong>
                {formatQty(resultStock)} {product.stock_unit}
              </strong>
              {unit === "purchase"
                ? ` (1 ${product.purchase_unit} = ${formatQty(Number(product.purchase_to_stock))} ${product.stock_unit})`
                : ""}
              . Stock após entrada:{" "}
              <strong>
                {formatQty(product.stock + resultStock)} {product.stock_unit}
              </strong>
              .
            </p>
            <div className="grid gap-4 sm:grid-cols-2">
              <TextField
                label={`Preço por ${unit === "purchase" ? product.purchase_unit : product.stock_unit} (€, opcional)`}
                value={price}
                onChange={setPrice}
                inputMode="decimal"
                placeholder="0,00"
              />
              <NativeSelect
                label="Fornecedor (opcional)"
                value={supplierId}
                onChange={setSupplierId}
                placeholder="—"
                options={(suppliers.data ?? [])
                  .filter((s) => s.active)
                  .map((s) => ({ value: s.id, label: s.name }))}
              />
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <TextField
                label={product.requires_lot ? "Lote — obrigatório" : "Lote (opcional)"}
                value={lot}
                onChange={setLot}
                placeholder="ex.: L2409A"
              />
              <TextField
                label={product.requires_expiry ? "Validade — obrigatória" : "Validade (opcional)"}
                value={expiry}
                onChange={setExpiry}
                type="date"
              />
            </div>

            <HaccpBlock
              state={haccp}
              onChange={setHaccp}
              refrigerated={product.refrigerated}
              findings={findings}
              maxTemp={limits.refrigeratedMaxTemp}
            />

            <TextField
              label="Observação (opcional)"
              value={note}
              onChange={setNote}
              placeholder="ex.: stock inicial contado em 1/9"
            />
            <Button type="submit" className="h-12 w-full text-base" disabled={!canSubmit}>
              {busy ? "A registar…" : "Registar entrada"}
            </Button>
            {!isSigned(haccp) && (
              <p className="text-center text-sm text-muted-foreground">
                Assine a verificação HACCP para registar.
              </p>
            )}
          </>
        ) : null}
      </form>
    </div>
  );
}
