import { createFileRoute, getRouteApi, redirect } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import { ShoppingBasket, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { AppShell } from "@/components/app/AppShell";
import {
  ProductGrid,
  QuantityStepper,
  StepHeader,
  StockWarning,
  SuccessScreen,
  formatQty,
} from "@/components/app/exit-ui";
import { hasRole } from "@/lib/auth-client";
import { productsQuery, type ProductWithStock } from "@/lib/queries";
import { submitOrQueue } from "@/lib/offline";

export const Route = createFileRoute("/_authenticated/cozinha")({
  head: () => ({ meta: [{ title: "Saída da cozinha — Gestão de Stocks" }] }),
  beforeLoad: ({ context }) => {
    if (!hasRole(context.me, "cozinha") && !hasRole(context.me, "responsavel")) {
      throw redirect({ to: "/inicio" });
    }
  },
  component: KitchenExitPage,
});

const authRoute = getRouteApi("/_authenticated");

type CartItem = { product: ProductWithStock; qty: number };

function KitchenExitPage() {
  const { me } = authRoute.useRouteContext();
  const [cart, setCart] = useState<CartItem[]>([]);
  const [editing, setEditing] = useState<ProductWithStock | null>(null);
  const [qty, setQty] = useState(1);
  const [view, setView] = useState<"pick" | "review" | "done">("pick");
  const [busy, setBusy] = useState(false);
  const [doneCount, setDoneCount] = useState(0);

  const products = useQuery(productsQuery({ warehouseCode: "alimentar" }));
  const queryClient = useQueryClient();

  const selectedIds = new Set(cart.map((c) => c.product.id));

  const openEditor = (p: ProductWithStock) => {
    const existing = cart.find((c) => c.product.id === p.id);
    setQty(existing?.qty ?? 1);
    setEditing(p);
  };

  const saveItem = () => {
    if (!editing) return;
    setCart((c) => {
      const rest = c.filter((x) => x.product.id !== editing.id);
      return qty > 0 ? [...rest, { product: editing, qty }] : rest;
    });
    setEditing(null);
  };

  const reset = useCallback(() => {
    setCart([]);
    setEditing(null);
    setView("pick");
  }, []);

  const confirm = async () => {
    if (cart.length === 0) return;
    setBusy(true);
    try {
      const { queued, result } = await submitOrQueue<{ count: number; overStock: number }>({
        staffId: me.staff.id,
        kind: "exit",
        label: `Saída cozinha: ${cart.length} produto(s)`,
        payload: { items: cart.map((c) => ({ productId: c.product.id, quantity: c.qty })) },
      });
      setDoneCount(cart.length);
      if (queued) toast.info("Sem rede — a saída ficou guardada e será enviada automaticamente.");
      else {
        if (result?.overStock) toast.warning(`${result.overStock} produto(s) acima do stock registado — ficou assinalado.`);
        await queryClient.invalidateQueries({ queryKey: ["products"] });
        await queryClient.invalidateQueries({ queryKey: ["movements"] });
      }
      setView("done");
    } catch (e) {
      console.error(e);
      toast.error(e instanceof Error && e.message ? e.message : "Não foi possível registar a saída. Tente novamente.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <AppShell me={me} title="Saída da cozinha" backTo="/inicio" tone="alimentar">
      {view === "pick" && !editing ? (
        <>
          <StepHeader step={1} total={2} title="Escolha os produtos" subtitle="Toque num produto para indicar a quantidade. Pode escolher vários." />
          {products.isLoading ? (
            <p className="py-10 text-center text-muted-foreground">A carregar…</p>
          ) : (
            <ProductGrid products={products.data ?? []} tone="alimentar" selectedIds={selectedIds} onPick={openEditor} />
          )}
          <div className="h-24" />
          <div className="fixed inset-x-0 bottom-0 z-20 border-t bg-card/95 p-4 backdrop-blur">
            <div className="mx-auto flex max-w-3xl items-center gap-3">
              <div className="flex items-center gap-2 text-lg font-bold">
                <ShoppingBasket className="size-6 text-wh-alimentar" />
                {cart.length} {cart.length === 1 ? "produto" : "produtos"}
              </div>
              <Button className="ml-auto h-14 rounded-2xl px-6 text-lg" disabled={cart.length === 0} onClick={() => setView("review")}>
                Rever e confirmar
              </Button>
            </div>
          </div>
        </>
      ) : null}

      {editing ? (
        <>
          <StepHeader step={1} total={2} title="Quantidade?" subtitle={editing.name} />
          <div className="rounded-3xl border bg-card p-6 shadow-sm">
            <QuantityStepper value={qty} onChange={setQty} unit={editing.consumption_unit} presets={[0.5, 1, 2, 5, 10]} />
          </div>
          <div className="mt-4">
            <StockWarning product={editing} qty={qty} />
          </div>
          <div className="mt-6 grid grid-cols-2 gap-3">
            <Button variant="outline" className="h-14 rounded-2xl text-lg" onClick={() => setEditing(null)}>
              Cancelar
            </Button>
            <Button className="h-14 rounded-2xl text-lg" onClick={saveItem}>
              {qty > 0 ? "Adicionar" : "Remover"}
            </Button>
          </div>
        </>
      ) : null}

      {view === "review" ? (
        <>
          <StepHeader step={2} total={2} title="Confirmar saída" subtitle={`Registado por ${me.staff.name}`} />
          <div className="divide-y rounded-3xl border bg-card shadow-sm">
            {cart.map((c) => (
              <div key={c.product.id} className="flex items-center gap-3 px-5 py-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-bold">{c.product.name}</p>
                  <p className="text-sm text-muted-foreground">
                    {formatQty(c.qty)} {c.product.consumption_unit}
                  </p>
                </div>
                <Button variant="ghost" size="icon" className="touch-target" onClick={() => openEditor(c.product)} aria-label="Editar">
                  Editar
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="touch-target text-destructive"
                  aria-label="Remover"
                  onClick={() => setCart((x) => x.filter((i) => i.product.id !== c.product.id))}
                >
                  <Trash2 className="!size-5" />
                </Button>
              </div>
            ))}
          </div>
          <div className="mt-6 grid grid-cols-2 gap-3">
            <Button variant="outline" className="h-14 rounded-2xl text-lg" onClick={() => setView("pick")} disabled={busy}>
              Adicionar mais
            </Button>
            <Button className="h-14 rounded-2xl text-lg" onClick={confirm} disabled={busy || cart.length === 0}>
              {busy ? "A registar…" : "Confirmar saída"}
            </Button>
          </div>
        </>
      ) : null}

      {view === "done" ? (
        <SuccessScreen title="Saída registada" detail={`${doneCount} ${doneCount === 1 ? "produto" : "produtos"} dados de baixa no armazém alimentar.`} onDone={reset} />
      ) : null}
    </AppShell>
  );
}
