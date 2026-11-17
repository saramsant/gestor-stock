import { createFileRoute, getRouteApi, redirect } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { AppShell } from "@/components/app/AppShell";
import {
  BigTile,
  ProductGrid,
  QuantityStepper,
  StepHeader,
  StockWarning,
  SuccessScreen,
  SummaryRow,
  formatQty,
} from "@/components/app/exit-ui";
import { hasRole } from "@/lib/auth-client";
import { productsQuery, zonesQuery, type ProductWithStock, type Zone } from "@/lib/queries";
import { submitOrQueue } from "@/lib/offline";

export const Route = createFileRoute("/_authenticated/limpeza")({
  head: () => ({ meta: [{ title: "Saída de limpeza — Gestão de Stocks" }] }),
  beforeLoad: ({ context }) => {
    if (!hasRole(context.me, "auxiliar") && !hasRole(context.me, "responsavel")) {
      throw redirect({ to: "/inicio" });
    }
  },
  component: CleaningExitPage,
});

const authRoute = getRouteApi("/_authenticated");

type Step = "product" | "quantity" | "zone" | "confirm" | "done";

function CleaningExitPage() {
  const { me } = authRoute.useRouteContext();
  const [step, setStep] = useState<Step>("product");
  const [product, setProduct] = useState<ProductWithStock | null>(null);
  const [zone, setZone] = useState<Zone | null>(null);
  const [qty, setQty] = useState(1);
  const [busy, setBusy] = useState(false);

  const products = useQuery(productsQuery({ warehouseCode: "limpeza" }));
  const zones = useQuery(zonesQuery());
  const queryClient = useQueryClient();

  const reset = useCallback(() => {
    setStep("product");
    setProduct(null);
    setZone(null);
    setQty(1);
  }, []);

  const confirm = async () => {
    if (!product || qty <= 0) return;
    setBusy(true);
    try {
      const { queued, result } = await submitOrQueue<{ overStock: number }>({
        staffId: me.staff.id,
        kind: "exit",
        label: `Saída limpeza: ${product.name} × ${qty}${zone ? ` → ${zone.name}` : ""}`,
        payload: { items: [{ productId: product.id, quantity: qty }], zoneId: zone?.id ?? null },
      });
      if (queued) toast.info("Sem rede — a saída ficou guardada e será enviada automaticamente.");
      else {
        if (result?.overStock) toast.warning("Quantidade acima do stock registado — ficou assinalado.");
        await queryClient.invalidateQueries({ queryKey: ["products"] });
        await queryClient.invalidateQueries({ queryKey: ["movements"] });
      }
      setStep("done");
    } catch (e) {
      console.error(e);
      toast.error(e instanceof Error && e.message ? e.message : "Não foi possível registar a saída. Tente novamente.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <AppShell me={me} title="Saída de limpeza" backTo="/inicio" tone="limpeza">
      {step === "product" ? (
        <>
          <StepHeader step={1} total={4} title="Que produto?" />
          {products.isLoading ? (
            <p className="py-10 text-center text-muted-foreground">A carregar…</p>
          ) : (
            <ProductGrid
              products={products.data ?? []}
              tone="limpeza"
              onPick={(p) => {
                setProduct(p);
                setQty(1);
                setStep("quantity");
              }}
            />
          )}
        </>
      ) : null}

      {step === "quantity" && product ? (
        <>
          <StepHeader step={2} total={4} title="Quantidade?" subtitle={product.name} />
          <div className="rounded-3xl border bg-card p-6 shadow-sm">
            <QuantityStepper value={qty} onChange={setQty} unit={product.consumption_unit} />
          </div>
          <div className="mt-4">
            <StockWarning product={product} qty={qty} />
          </div>
          <div className="mt-6 grid grid-cols-2 gap-3">
            <Button variant="outline" className="h-14 rounded-2xl text-lg" onClick={() => setStep("product")}>
              Voltar
            </Button>
            <Button className="h-14 rounded-2xl text-lg" disabled={qty <= 0} onClick={() => setStep("zone")}>
              Seguinte
            </Button>
          </div>
        </>
      ) : null}

      {step === "zone" && product ? (
        <>
          <StepHeader step={3} total={4} title="Para que zona?" subtitle="Opcional — pode saltar este passo." />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {(zones.data ?? []).map((z) => (
              <BigTile
                key={z.id}
                title={z.name}
                selected={zone?.id === z.id}
                onClick={() => {
                  setZone(z);
                  setStep("confirm");
                }}
              />
            ))}
          </div>
          <div className="mt-6 grid grid-cols-2 gap-3">
            <Button variant="outline" className="h-14 rounded-2xl text-lg" onClick={() => setStep("quantity")}>
              Voltar
            </Button>
            <Button
              variant="secondary"
              className="h-14 rounded-2xl text-lg"
              onClick={() => {
                setZone(null);
                setStep("confirm");
              }}
            >
              Sem zona
            </Button>
          </div>
        </>
      ) : null}

      {step === "confirm" && product ? (
        <>
          <StepHeader step={4} total={4} title="Confirmar" />
          <div className="rounded-3xl border bg-card px-5 py-2 shadow-sm">
            <SummaryRow label="Produto" value={product.name} />
            <SummaryRow label="Quantidade" value={`${formatQty(qty)} ${product.consumption_unit}`} />
            <SummaryRow label="Zona" value={zone?.name ?? "—"} />
            <SummaryRow label="Registado por" value={me.staff.name} />
          </div>
          <div className="mt-6 grid grid-cols-2 gap-3">
            <Button variant="outline" className="h-14 rounded-2xl text-lg" onClick={() => setStep("zone")} disabled={busy}>
              Voltar
            </Button>
            <Button className="h-14 rounded-2xl text-lg" onClick={confirm} disabled={busy}>
              {busy ? "A registar…" : "Confirmar saída"}
            </Button>
          </div>
        </>
      ) : null}

      {step === "done" && product ? (
        <SuccessScreen title="Saída registada" detail={`${formatQty(qty)} ${product.consumption_unit} de ${product.name}${zone ? ` · ${zone.name}` : ""}.`} onDone={reset} />
      ) : null}
    </AppShell>
  );
}
