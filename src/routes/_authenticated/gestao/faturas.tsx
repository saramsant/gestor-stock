import { createFileRoute, getRouteApi, Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  FileText,
  Loader2,
  Upload,
  Eye,
  Check,
  X,
  RefreshCw,
  AlertCircle,
  Calendar,
  Hash,
  Euro,
  Building2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { PageHeader, TextField, NativeSelect, toNum } from "@/components/app/form";
import { formatMoney } from "@/lib/format";
import { formatQty } from "@/components/app/exit-ui";
import { HaccpBlock, emptyHaccp, haccpToInput } from "@/components/app/HaccpBlock";
import { evaluateHaccp, type Finding } from "@/lib/haccp";
import { invoicesQuery, invoiceDetailQuery, productsQuery, suppliersQuery, type InvoiceItemWithProduct, type ProductWithStock, type Supplier } from "@/lib/queries";
import { uploadInvoice, extractInvoice, confirmInvoice, cancelInvoice } from "@/lib/invoice.functions";

const authRoute = getRouteApi("/_authenticated");

export const Route = createFileRoute("/_authenticated/gestao/faturas")({
  head: () => ({ meta: [{ title: "Faturas — Gestão de Stocks" }] }),
  component: InvoicesPage,
});

const STATUS_LABELS: Record<string, string> = {
  rascunho: "Rascunho",
  confirmada: "Confirmada",
  anulada: "Anulada",
};

const STATUS_VARIANTS: Record<string, "default" | "secondary" | "destructive" | "outline"> = {
  rascunho: "secondary",
  confirmada: "default",
  anulada: "outline",
};

function InvoicesPage() {
  const queryClient = useQueryClient();
  const invoices = useQuery(invoicesQuery);
  const products = useQuery(productsQuery());
  const suppliers = useQuery(suppliersQuery);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const doUpload = useServerFn(uploadInvoice);
  const doExtract = useServerFn(extractInvoice);

  const handleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      toast.error("Só são aceites imagens (PNG, JPEG, WebP)");
      return;
    }
    setUploading(true);
    try {
      const b64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const result = (reader.result as string | null) ?? "";
          resolve(result.split(",")[1] ?? "");
        };
        reader.onerror = () => reject(new Error("Erro ao ler ficheiro"));
        reader.readAsDataURL(file);
      });
      const { invoiceId } = await doUpload({
        data: { fileName: file.name, contentType: file.type, fileBase64: b64 },
      });
      toast.success("Fatura carregada. A extrair dados…");
      await doExtract({ data: { invoiceId } });
      toast.success("Dados extraídos com sucesso");
      await queryClient.invalidateQueries({ queryKey: ["invoices"] });
      await queryClient.invalidateQueries({ queryKey: ["suppliers"] });
      setSelectedId(invoiceId);
    } catch (err) {
      console.error(err);
      toast.error("Erro ao carregar ou extrair fatura");
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  return (
    <div>
      <PageHeader title="Faturas" description="Carregue fotos de faturas, confira os dados extraídos e confirme as entradas de stock." />

      <div className="mb-4 flex items-center gap-3">
        <input
          ref={fileRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          className="hidden"
          onChange={handleFile}
        />
        <Button
          type="button"
          className="h-12 gap-2 text-base"
          onClick={() => fileRef.current?.click()}
          disabled={uploading}
        >
          {uploading ? <Loader2 className="size-5 animate-spin" /> : <Upload className="size-5" />}
          Carregar fatura
        </Button>
        <p className="text-sm text-muted-foreground">PNG, JPEG ou WebP, até 10 MB</p>
      </div>

      {!invoices.data?.length ? (
        <div className="rounded-2xl border border-dashed px-5 py-10 text-center text-muted-foreground">
          <FileText className="mx-auto mb-2 size-8" />
          <p className="font-semibold">Sem faturas</p>
          <p>Carregue a primeira foto de uma fatura para começar.</p>
        </div>
      ) : (
        <div className="space-y-3">
          {invoices.data.map((inv) => (
            <button
              key={inv.id}
              onClick={() => setSelectedId(inv.id)}
              className="flex w-full items-center justify-between rounded-2xl border bg-card p-4 text-left shadow-sm transition hover:bg-secondary/40"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <FileText className="size-5 shrink-0 text-muted-foreground" />
                  <span className="truncate font-semibold">{inv.file_name}</span>
                  <Badge variant={STATUS_VARIANTS[inv.status] ?? "secondary"}>{STATUS_LABELS[inv.status] ?? inv.status}</Badge>
                </div>
                <div className="mt-1 flex flex-wrap gap-x-4 text-sm text-muted-foreground">
                  {inv.invoice_number && <span><Hash className="inline size-3.5" /> {inv.invoice_number}</span>}
                  {inv.invoice_date && <span><Calendar className="inline size-3.5" /> {inv.invoice_date}</span>}
                  {inv.supplier?.name && <span><Building2 className="inline size-3.5" /> {inv.supplier.name}</span>}
                  {inv.total_amount != null && <span><Euro className="inline size-3.5" /> {formatMoney(inv.total_amount)}</span>}
                  <span>{inv.item_count} linha(s)</span>
                </div>
              </div>
              <Eye className="size-5 shrink-0 text-muted-foreground" />
            </button>
          ))}
        </div>
      )}

      {selectedId && (
        <InvoiceDetail
          invoiceId={selectedId}
          onClose={() => setSelectedId(null)}
          products={products.data ?? []}
          suppliers={suppliers.data ?? []}
        />
      )}
    </div>
  );
}

function InvoiceDetail({
  invoiceId,
  onClose,
  products,
  suppliers,
}: {
  invoiceId: string;
  onClose: () => void;
  products: ProductWithStock[];
  suppliers: Supplier[];
}) {
  const queryClient = useQueryClient();
  const { me } = authRoute.useRouteContext();
  const detail = useQuery(invoiceDetailQuery(invoiceId));
  const doExtract = useServerFn(extractInvoice);
  const doConfirm = useServerFn(confirmInvoice);
  const doCancel = useServerFn(cancelInvoice);

  const [extracting, setExtracting] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [cancelling, setCancelling] = useState(false);

  const invoice = detail.data?.invoice;
  const items = detail.data?.items ?? [];

  const [supplierId, setSupplierId] = useState("");
  const [invoiceNumber, setInvoiceNumber] = useState("");
  const [invoiceDate, setInvoiceDate] = useState("");
  const [totalAmount, setTotalAmount] = useState("");

  // Local editable copy of items
  const [editedItems, setEditedItems] = useState<InvoiceItemWithProduct[]>([]);

  // Sync when invoice detail loads
  useEffect(() => {
    if (!invoice) return;
    setSupplierId(invoice.supplier_id ?? "");
    setInvoiceNumber(invoice.invoice_number ?? "");
    setInvoiceDate(invoice.invoice_date ?? "");
    setTotalAmount(invoice.total_amount?.toString() ?? "");
  }, [invoice?.id, invoice?.supplier_id, invoice?.invoice_number, invoice?.invoice_date, invoice?.total_amount]);

  useEffect(() => {
    setEditedItems(items);
  }, [items.map((i) => i.id).join(",")]);

  const isConfirmed = invoice?.status === "confirmada";
  const isCancelled = invoice?.status === "anulada";
  const readonly = isConfirmed || isCancelled;

  // HACCP
  const [haccp, setHaccp] = useState(emptyHaccp);
  const confirmedWithProduct = editedItems.filter((it) => it.status === "confirmado" && it.product_id);
  const anyRefrigerated = confirmedWithProduct.some((it) => products.find((p) => p.id === it.product_id)?.refrigerated);
  const findings = useMemo(() => {
    const temp = haccp.tempUnknown ? null : haccp.temperature.trim() ? toNum(haccp.temperature) : null;
    const seen = new Set<string>();
    const out: Finding[] = [];
    for (const it of confirmedWithProduct) {
      const p = products.find((x) => x.id === it.product_id);
      for (const f of evaluateHaccp({ refrigerated: !!p?.refrigerated, transportTemperature: temp, temperatureUnknown: haccp.tempUnknown, packagingStatus: haccp.packaging, expiryDate: it.expiry_date ?? null })) {
        const key = f.type + f.description;
        if (!seen.has(key)) {
          seen.add(key);
          out.push(f);
        }
      }
    }
    return out;
  }, [confirmedWithProduct.map((i) => `${i.id}:${i.product_id}:${i.expiry_date}`).join(","), haccp.temperature, haccp.tempUnknown, haccp.packaging, products]);

  const updateItem = (id: string, patch: Partial<InvoiceItemWithProduct>) => {
    setEditedItems((prev) => prev.map((it) => (it.id === id ? { ...it, ...patch } : it)));
  };

  const handleExtract = async () => {
    setExtracting(true);
    try {
      await doExtract({ data: { invoiceId } });
      await queryClient.invalidateQueries({ queryKey: ["invoices", invoiceId] });
      await queryClient.invalidateQueries({ queryKey: ["invoices"] });
      await queryClient.invalidateQueries({ queryKey: ["suppliers"] });
      setEditedItems([]); // force resync
      toast.success("Extração repetida com sucesso");
    } catch (err) {
      console.error(err);
      toast.error("Erro na extração");
    } finally {
      setExtracting(false);
    }
  };

  const handleConfirm = async () => {
    setConfirming(true);
    try {
      const res = await doConfirm({
        data: {
          invoiceId,
          supplierId: supplierId || null,
          invoiceNumber: invoiceNumber || null,
          invoiceDate: invoiceDate || null,
          totalAmount: totalAmount.trim() ? Number(totalAmount.replace(",", ".")) : null,
          items: editedItems.map((it) => ({
            itemId: it.id,
            productId: it.product_id ?? null,
            description: it.description,
            quantity: Number(it.quantity),
            unit: it.unit,
            unitPrice: it.unit_price != null ? Number(it.unit_price) : null,
            totalPrice: it.total_price != null ? Number(it.total_price) : null,
            lot: it.lot ?? null,
            expiryDate: it.expiry_date ?? null,
            status: it.status as "pendente" | "ignorado" | "confirmado",
          })),
          haccp: confirmedWithProduct.length > 0 ? haccpToInput(haccp, me.staff.name) : null,
        },
      });
      toast.success("Fatura confirmada e entradas de stock registadas");
      if (res.findings.length > 0) toast.warning(`${res.findings.length} não conformidade(s) registada(s) em HACCP`);
      await queryClient.invalidateQueries({ queryKey: ["haccp"] });
      await queryClient.invalidateQueries({ queryKey: ["invoices", invoiceId] });
      await queryClient.invalidateQueries({ queryKey: ["invoices"] });
      await queryClient.invalidateQueries({ queryKey: ["products"] });
      await queryClient.invalidateQueries({ queryKey: ["movements"] });
    } catch (err) {
      console.error(err);
      toast.error(err instanceof Error && err.message ? err.message : "Erro ao confirmar fatura");
    } finally {
      setConfirming(false);
    }
  };

  const handleCancel = async () => {
    if (!confirm("Tem a certeza que pretende anular esta fatura? As entradas de stock serão estornadas (ficam registadas no histórico de movimentos).")) return;
    setCancelling(true);
    try {
      await doCancel({ data: { invoiceId } });
      toast.success("Fatura anulada");
      await queryClient.invalidateQueries({ queryKey: ["invoices", invoiceId] });
      await queryClient.invalidateQueries({ queryKey: ["invoices"] });
      await queryClient.invalidateQueries({ queryKey: ["products"] });
      await queryClient.invalidateQueries({ queryKey: ["movements"] });
    } catch (err) {
      console.error(err);
      toast.error(err instanceof Error && err.message ? err.message : "Erro ao anular fatura");
    } finally {
      setCancelling(false);
    }
  };

  if (!invoice) return null;

  const unmatched = editedItems.filter((it) => it.status !== "ignorado" && !it.product_id).length;
  // Linhas marcadas para dar entrada mas sem produto: a confirmação seria recusada.
  const confirmedWithoutProduct = editedItems.some((it) => it.status === "confirmado" && !it.product_id);

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/50 p-4">
      <div className="my-4 w-full max-w-4xl rounded-3xl bg-background p-5 shadow-xl">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-xl font-bold">Detalhe da fatura</h2>
          <Button variant="ghost" size="icon" onClick={onClose} className="touch-target">
            <X className="size-5" />
          </Button>
        </div>

        <div className="mb-4 rounded-2xl border bg-card p-4">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <NativeSelect
              label="Fornecedor"
              value={supplierId}
              onChange={setSupplierId}
              disabled={readonly}
              placeholder="—"
              options={suppliers.filter((s) => s.active).map((s) => ({ value: s.id, label: s.name }))}
            />
            <TextField label="N.º fatura" value={invoiceNumber} onChange={setInvoiceNumber} disabled={readonly} />
            <TextField label="Data" type="date" value={invoiceDate} onChange={setInvoiceDate} disabled={readonly} />
            <TextField label="Total (€)" value={totalAmount} onChange={setTotalAmount} disabled={readonly} inputMode="decimal" />
          </div>
        </div>

        {unmatched > 0 && !readonly && (
          <div className="mb-4 flex items-center gap-2 rounded-xl bg-warning/15 p-3 text-sm text-warning-foreground">
            <AlertCircle className="size-5 shrink-0" />
            {unmatched} linha(s) sem produto correspondente. Escolha o produto ou marque como ignorado.
          </div>
        )}

        <div className="max-h-[50vh] overflow-auto rounded-2xl border">
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-muted">
              <tr>
                <th className="px-3 py-2 text-left font-semibold">Produto</th>
                <th className="px-3 py-2 text-left font-semibold">Qtd</th>
                <th className="px-3 py-2 text-left font-semibold">Unid.</th>
                <th className="px-3 py-2 text-left font-semibold">Preço</th>
                <th className="px-3 py-2 text-left font-semibold">Lote/Val.</th>
                <th className="px-3 py-2 text-left font-semibold">Estado</th>
              </tr>
            </thead>
            <tbody>
              {editedItems.map((it) => (
                <tr key={it.id} className="border-t">
                  <td className="px-3 py-2">
                    {readonly ? (
                      <span>{it.description}</span>
                    ) : (
                      <>
                        <select
                          value={it.product_id ?? ""}
                          onChange={(e) => updateItem(it.id, { product_id: e.target.value || null })}
                          className="mb-1 h-10 w-full rounded-md border border-input bg-background px-2 text-sm outline-none focus:ring-1 focus:ring-ring"
                        >
                          <option value="">Escolher produto…</option>
                          {products.map((p) => (
                            <option key={p.id} value={p.id}>{`${p.name} (${p.warehouse.name})`}</option>
                          ))}
                        </select>
                        <Input
                          value={it.description}
                          onChange={(e) => updateItem(it.id, { description: e.target.value })}
                          placeholder="Descrição"
                          className="h-10 text-sm"
                        />
                      </>
                    )}
                  </td>
                  <td className="px-3 py-2">
                    <Input
                      value={it.quantity.toString()}
                      onChange={(e) => updateItem(it.id, { quantity: Number(e.target.value.replace(",", ".")) || 0 })}
                      disabled={readonly}
                      inputMode="decimal"
                      className="h-10 text-sm"
                    />
                  </td>
                  <td className="px-3 py-2">
                    <Input
                      value={it.unit}
                      onChange={(e) => updateItem(it.id, { unit: e.target.value })}
                      disabled={readonly}
                      className="h-10 text-sm"
                    />
                  </td>
                  <td className="px-3 py-2">
                    <Input
                      value={it.unit_price?.toString() ?? ""}
                      onChange={(e) => updateItem(it.id, { unit_price: e.target.value.trim() ? Number(e.target.value.replace(",", ".")) : null })}
                      disabled={readonly}
                      inputMode="decimal"
                      placeholder="€"
                      className="h-10 text-sm"
                    />
                  </td>
                  <td className="px-3 py-2">
                    <div className="space-y-1">
                      <Input
                        value={it.lot ?? ""}
                        onChange={(e) => updateItem(it.id, { lot: e.target.value })}
                        disabled={readonly}
                        placeholder="Lote"
                        className="h-10 text-sm"
                      />
                      <Input
                        type="date"
                        value={it.expiry_date ?? ""}
                        onChange={(e) => updateItem(it.id, { expiry_date: e.target.value || null })}
                        disabled={readonly}
                        className="h-10 text-sm"
                      />
                    </div>
                  </td>
                  <td className="px-3 py-2">
                    <select
                      value={it.status}
                      onChange={(e) => updateItem(it.id, { status: e.target.value as any })}
                      disabled={readonly}
                      className="h-10 w-full rounded-md border border-input bg-background px-2 text-sm outline-none focus:ring-1 focus:ring-ring disabled:opacity-60"
                    >
                      <option value="pendente">Pendente</option>
                      <option value="confirmado">Confirmar</option>
                      <option value="ignorado">Ignorar</option>
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {!readonly && confirmedWithProduct.length > 0 && (
          <div className="mt-4">
            <HaccpBlock state={haccp} onChange={setHaccp} refrigerated={anyRefrigerated} findings={findings} signerName={me.staff.name} />
          </div>
        )}

        <div className="mt-4 flex flex-wrap gap-3">
          {!readonly && (
            <>

              <Button type="button" variant="outline" className="h-12 gap-2" onClick={handleExtract} disabled={extracting}>
                {extracting ? <Loader2 className="size-5 animate-spin" /> : <RefreshCw className="size-5" />}
                Reextrair
              </Button>
              <Button
                type="button"
                className="h-12 gap-2"
                onClick={handleConfirm}
                disabled={confirming || confirmedWithoutProduct || editedItems.every((it) => it.status !== "confirmado") || (confirmedWithProduct.length > 0 && (!haccp.signed || (anyRefrigerated && !haccp.tempUnknown && !haccp.temperature.trim())))}
              >
                {confirming ? <Loader2 className="size-5 animate-spin" /> : <Check className="size-5" />}
                Confirmar entradas
              </Button>
              <Button type="button" variant="destructive" className="h-12 gap-2" onClick={handleCancel} disabled={cancelling}>
                {cancelling ? <Loader2 className="size-5 animate-spin" /> : <X className="size-5" />}
                Anular
              </Button>
            </>
          )}
          {isConfirmed && (
            <Badge variant="default" className="h-12 px-4 text-base">
              <Check className="mr-2 size-4" /> Confirmada
            </Badge>
          )}
          {isCancelled && (
            <Badge variant="outline" className="h-12 px-4 text-base">
              Anulada
            </Badge>
          )}
        </div>
      </div>
    </div>
  );
}
