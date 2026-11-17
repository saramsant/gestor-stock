import { createFileRoute, getRouteApi, redirect } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { AppShell } from "@/components/app/AppShell";
import {
  BigTile,
  ProductGrid,
  QuantityStepper,
  SearchBox,
  StepHeader,
  StockWarning,
  SuccessScreen,
  SummaryRow,
  formatQty,
} from "@/components/app/exit-ui";
import { hasRole } from "@/lib/auth-client";
import { productsQuery, residentsQuery, type ProductWithStock, type Resident } from "@/lib/queries";
import { submitOrQueue } from "@/lib/offline";

export const Route = createFileRoute("/_authenticated/saida")({
  head: () => ({ meta: [{ title: "Saída para utente — Gestão de Stocks" }] }),
  beforeLoad: ({ context }) => {
    if (!hasRole(context.me, "auxiliar") && !hasRole(context.me, "responsavel")) {
      throw redirect({ to: "/inicio" });
    }
  },
  component: ResidentExitPage,
});

const authRoute = getRouteApi("/_authenticated");

type Step = "resident" | "product" | "quantity" | "confirm" | "done";

function ResidentExitPage() {
  const { me } = authRoute.useRouteContext();
  const [step, setStep] = useState<Step>("resident");
  const [resident, setResident] = useState<Resident | null>(null);
  const [product, setProduct] = useState<ProductWithStock | null>(null);
  const [qty, setQty] = useState(1);
  const [busy, setBusy] = useState(false);
  const [q, setQ] = useState("");

  const residents = useQuery(residentsQuery());
  const products = useQuery(productsQuery({ warehouseCode: "higiene" }));
  const queryClient = useQueryClient();

  const filteredResidents = useMemo(() => {
    const s = q.trim().toLowerCase();
    return (residents.data ?? []).filter(
      (r) => !s || r.name.toLowerCase().includes(s) || (r.room ?? "").toLowerCase().includes(s),
    );
  }, [residents.data, q]);

  const reset = useCallback(() => {
    setStep("resident");
    setResident(null);
    setProduct(null);
    setQty(1);
    setQ("");
  }, []);

  const confirm = async () => {
    if (!resident || !product || qty <= 0) return;
    setBusy(true);
    try {
      const { queued, result } = await submitOrQueue<{ overStock: number }>({
        staffId: me.staff.id,
        kind: "exit",
        label: `Saída: ${product.name} × ${qty} → ${resident.name}`,
        payload: { items: [{ productId: product.id, quantity: qty }], residentId: resident.id },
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
    <AppShell me={me} title="Saída para utente" backTo="/inicio" tone="higiene">
      {step === "resident" ? (
        <>
          <StepHeader step={1} total={4} title="Quem é o utente?" />
          <SearchBox value={q} onChange={setQ} placeholder="Procurar por nome ou quarto…" />
          {residents.isLoading ? (
            <p className="py-10 text-center text-muted-foreground">A carregar…</p>
          ) : filteredResidents.length === 0 ? (
            <p className="py-10 text-center text-muted-foreground">
              {residents.data?.length ? "Nenhum utente encontrado." : "Ainda não há utentes registados. Peça ao responsável para os adicionar."}
            </p>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {filteredResidents.map((r) => (
                <BigTile
                  key={r.id}
                  title={r.name}
                  subtitle={[r.room ? `Quarto ${r.room}` : null, r.wing].filter(Boolean).join(" · ") || undefined}
                  onClick={() => {
                    setResident(r);
                    setStep("product");
                  }}
                />
              ))}
            </div>
          )}
        </>
      ) : null}

      {step === "product" && resident ? (
        <>
          <StepHeader step={2} total={4} title="Que produto?" subtitle={`Para ${resident.name}`} />
          {products.isLoading ? (
            <p className="py-10 text-center text-muted-foreground">A carregar…</p>
          ) : (
            <ProductGrid
              products={products.data ?? []}
              tone="higiene"
              onPick={(p) => {
                setProduct(p);
                setQty(1);
                setStep("quantity");
              }}
            />
          )}
          <Button variant="ghost" className="mt-6 h-12 w-full" onClick={() => setStep("resident")}>
            Voltar
          </Button>
        </>
      ) : null}

      {step === "quantity" && product && resident ? (
        <>
          <StepHeader step={3} total={4} title="Quantidade?" subtitle={`${product.name} · ${resident.name}`} />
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
            <Button className="h-14 rounded-2xl text-lg" disabled={qty <= 0} onClick={() => setStep("confirm")}>
              Seguinte
            </Button>
          </div>
        </>
      ) : null}

      {step === "confirm" && product && resident ? (
        <>
          <StepHeader step={4} total={4} title="Confirmar" />
          <div className="rounded-3xl border bg-card px-5 py-2 shadow-sm">
            <SummaryRow label="Utente" value={resident.name} />
            <SummaryRow label="Produto" value={product.name} />
            <SummaryRow label="Quantidade" value={`${formatQty(qty)} ${product.consumption_unit}`} />
            <SummaryRow label="Registado por" value={me.staff.name} />
          </div>
          <div className="mt-6 grid grid-cols-2 gap-3">
            <Button variant="outline" className="h-14 rounded-2xl text-lg" onClick={() => setStep("quantity")} disabled={busy}>
              Voltar
            </Button>
            <Button className="h-14 rounded-2xl text-lg" onClick={confirm} disabled={busy}>
              {busy ? "A registar…" : "Confirmar saída"}
            </Button>
          </div>
        </>
      ) : null}

      {step === "done" && product && resident ? (
        <SuccessScreen
          title="Saída registada"
          detail={`${formatQty(qty)} ${product.consumption_unit} de ${product.name} para ${resident.name}.`}
          onDone={reset}
        />
      ) : null}
    </AppShell>
  );
}
