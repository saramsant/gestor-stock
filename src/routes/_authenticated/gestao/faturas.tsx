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
  Plus,
  Sparkles,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { supabase } from "@/integrations/supabase/client";
import { isValidNif, normalizeNif } from "@/lib/nif";
import { PageHeader, TextField, NativeSelect, toNum } from "@/components/app/form";
import { formatMoney } from "@/lib/format";
import { formatQty } from "@/components/app/exit-ui";
import { HaccpBlock, emptyHaccp, haccpToInput } from "@/components/app/HaccpBlock";
import { evaluateHaccp, type Finding } from "@/lib/haccp";
import { invoicesQuery, invoiceDetailQuery, productsQuery, suppliersQuery, warehousesQuery, type InvoiceItemWithProduct, type ProductWithStock, type Supplier } from "@/lib/queries";
import { uploadInvoice, extractInvoice, confirmInvoice, cancelInvoice, type ExtractInvoiceResult } from "@/lib/invoice.functions";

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

const ACCEPTED_TYPES = ["image/png", "image/jpeg", "image/webp", "application/pdf"];
const NEW_SUPPLIER = "__novo__";

type ExtractFn = (opts: { data: { invoiceId: string; pageImages?: string[] } }) => Promise<ExtractInvoiceResult>;

/**
 * Extrai os dados com IA. Para PDFs, tenta primeiro enviar o PDF tal como está;
 * se a IA não o aceitar, converte as páginas em imagens no aparelho e tenta de novo.
 */
async function extractWithFallback(doExtract: ExtractFn, invoiceId: string, getPdf: () => Promise<ArrayBuffer>) {
  const first = await doExtract({ data: { invoiceId } });
  if (first.ok) return first;
  toast.info("A converter as páginas do PDF em imagens…");
  const { pdfToJpegPages } = await import("@/lib/pdf-pages");
  const pages = await pdfToJpegPages(await getPdf());
  if (!pages.length) throw new Error("O PDF não tem páginas legíveis");
  const second = await doExtract({ data: { invoiceId, pageImages: pages } });
  if (!second.ok) throw new Error(second.reason);
  return second;
}

function reportExtraction(res: Extract<ExtractInvoiceResult, { ok: true }>) {
  toast.success(`Dados extraídos: ${res.itemCount} linha(s)`);
  if (res.duplicateOf) {
    toast.warning(
      `Atenção: possível fatura duplicada — o n.º ${res.duplicateOf.invoiceNumber ?? ""} deste fornecedor já existe (${res.duplicateOf.fileName}, ${STATUS_LABELS[res.duplicateOf.status]?.toLowerCase() ?? res.duplicateOf.status}).`,
      { duration: 10000 },
    );
  }
}

function errorMessage(err: unknown, fallback: string) {
  return err instanceof Error && err.message ? err.message : fallback;
}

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
    if (!ACCEPTED_TYPES.includes(file.type)) {
      toast.error("Só são aceites PDF ou imagens (PNG, JPEG, WebP)");
      if (fileRef.current) fileRef.current.value = "";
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
      const { invoiceId, duplicateFile } = await doUpload({
        data: { fileName: file.name, contentType: file.type, fileBase64: b64 },
      });
      if (duplicateFile) {
        toast.warning(`Este ficheiro já foi carregado («${duplicateFile.fileName}», ${STATUS_LABELS[duplicateFile.status]?.toLowerCase() ?? duplicateFile.status}). A abrir essa fatura.`, { duration: 8000 });
        setSelectedId(invoiceId);
        return;
      }
      await queryClient.invalidateQueries({ queryKey: ["invoices"] });
      toast.info("Fatura carregada. A extrair dados…");
      try {
        reportExtraction(await extractWithFallback(doExtract, invoiceId, () => file.arrayBuffer()));
      } catch (err) {
        console.error(err);
        toast.error(`Fatura guardada, mas a extração falhou: ${errorMessage(err, "erro desconhecido")}. Pode tentar «Reextrair» ou preencher à mão.`, { duration: 10000 });
      }
      await queryClient.invalidateQueries({ queryKey: ["invoices"] });
      setSelectedId(invoiceId);
    } catch (err) {
      console.error(err);
      toast.error(errorMessage(err, "Erro ao carregar a fatura"));
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  return (
    <div>
      <PageHeader title="Faturas" description="Carregue faturas (PDF ou foto), confira os dados extraídos e confirme as entradas de stock." />

      <div className="mb-4 flex items-center gap-3">
        <input
          ref={fileRef}
          type="file"
          accept="application/pdf,image/png,image/jpeg,image/webp"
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
        <p className="text-sm text-muted-foreground">PDF, PNG, JPEG ou WebP, até 10 MB</p>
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
  const [newSupplierName, setNewSupplierName] = useState("");
  const [newSupplierNif, setNewSupplierNif] = useState("");
  const [creatingFor, setCreatingFor] = useState<InvoiceItemWithProduct | null>(null);
  const [invoiceNumber, setInvoiceNumber] = useState("");
  const [invoiceDate, setInvoiceDate] = useState("");
  const [totalAmount, setTotalAmount] = useState("");

  // Local editable copy of items
  const [editedItems, setEditedItems] = useState<InvoiceItemWithProduct[]>([]);

  // Sync when invoice detail loads
  useEffect(() => {
    if (!invoice) return;
    const extracted = (invoice.extracted_json ?? {}) as { supplier_name?: string | null; supplier_nif?: string | null };
    const extractedName = extracted.supplier_name?.trim() ?? "";
    setSupplierId(invoice.supplier_id ?? (extractedName ? NEW_SUPPLIER : ""));
    setNewSupplierName(extractedName);
    setNewSupplierNif(extracted.supplier_nif?.trim() ?? "");
    setInvoiceNumber(invoice.invoice_number ?? "");
    setInvoiceDate(invoice.invoice_date ?? "");
    setTotalAmount(invoice.total_amount?.toString() ?? "");
  }, [invoice?.id, invoice?.supplier_id, invoice?.invoice_number, invoice?.invoice_date, invoice?.total_amount, invoice?.updated_at]);

  useEffect(() => {
    setEditedItems(items);
  }, [items.map((i) => i.id).join(",")]);

  const isNewSupplier = supplierId === NEW_SUPPLIER;
  const nifInvalid = isNewSupplier && newSupplierNif.trim() !== "" && !isValidNif(newSupplierNif);

  // Fatura com o mesmo n.º e fornecedor (ou NIF) já carregada.
  const dupNif = isNewSupplier && newSupplierNif.trim() ? normalizeNif(newSupplierNif) : null;
  const realSupplierId = supplierId && !isNewSupplier ? supplierId : null;
  const duplicates = useQuery({
    queryKey: ["invoice-duplicates", invoiceId, invoiceNumber.trim(), realSupplierId, dupNif],
    enabled: invoice?.status === "rascunho" && invoiceNumber.trim() !== "",
    queryFn: async () => {
      const { data, error } = await supabase.rpc("find_duplicate_invoice", {
        _invoice_id: invoiceId,
        _invoice_number: invoiceNumber,
        ...(realSupplierId ? { _supplier_id: realSupplierId } : {}),
        ...(dupNif ? { _supplier_nif: dupNif } : {}),
      });
      if (error) throw error;
      return data ?? [];
    },
  });
  const confirmedDuplicate = duplicates.data?.find((d) => d.status === "confirmada");
  const draftDuplicate = duplicates.data?.find((d) => d.status === "rascunho");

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
      const res = await extractWithFallback(doExtract, invoiceId, async () => {
        if (!invoice?.file_path) throw new Error("Fatura sem ficheiro");
        const { data, error } = await supabase.storage.from("invoices").download(invoice.file_path);
        if (error || !data) throw new Error("Não foi possível descarregar o PDF");
        return data.arrayBuffer();
      });
      await queryClient.invalidateQueries({ queryKey: ["invoices", invoiceId] });
      await queryClient.invalidateQueries({ queryKey: ["invoices"] });
      reportExtraction(res);
    } catch (err) {
      console.error(err);
      toast.error(`Erro na extração: ${errorMessage(err, "erro desconhecido")}`);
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
          supplierId: realSupplierId,
          newSupplier: isNewSupplier && newSupplierName.trim() ? { name: newSupplierName.trim(), nif: newSupplierNif.trim() || null } : null,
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
      toast.success(res.supplierCreated ? `Fatura confirmada. Fornecedor «${newSupplierName.trim()}» criado.` : "Fatura confirmada e entradas de stock registadas");
      await queryClient.invalidateQueries({ queryKey: ["suppliers"] });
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
              options={[
                ...(!readonly ? [{ value: NEW_SUPPLIER, label: newSupplierName ? `Novo: ${newSupplierName}` : "Novo fornecedor…" }] : []),
                ...suppliers.filter((s) => s.active || s.id === supplierId).map((s) => ({ value: s.id, label: s.name })),
              ]}
            />
            <TextField label="N.º fatura" value={invoiceNumber} onChange={setInvoiceNumber} disabled={readonly} />
            <TextField label="Data" type="date" value={invoiceDate} onChange={setInvoiceDate} disabled={readonly} />
            <TextField label="Total (€)" value={totalAmount} onChange={setTotalAmount} disabled={readonly} inputMode="decimal" />
          </div>

          {isNewSupplier && !readonly && (
            <div className="mt-4 grid gap-4 rounded-xl bg-secondary/50 p-3 sm:grid-cols-2">
              <TextField label="Nome do fornecedor novo" value={newSupplierName} onChange={setNewSupplierName} />
              <div>
                <TextField label="NIF" value={newSupplierNif} onChange={setNewSupplierNif} inputMode="numeric" />
                {nifInvalid ? (
                  <p className="mt-1 text-sm text-destructive">NIF inválido — confira com a fatura ou deixe em branco.</p>
                ) : null}
              </div>
              <p className="text-sm text-muted-foreground sm:col-span-2">
                O fornecedor é criado ao confirmar a fatura. Se já existir um fornecedor com este NIF, é esse que fica associado.
              </p>
            </div>
          )}
        </div>

        {!readonly && confirmedDuplicate && (
          <div className="mb-4 flex items-center gap-2 rounded-xl border border-destructive/40 bg-destructive/10 p-3 text-sm">
            <AlertCircle className="size-5 shrink-0 text-destructive" />
            <span>
              <strong>Fatura duplicada.</strong> A fatura {confirmedDuplicate.invoice_number} de {confirmedDuplicate.supplier_name ?? "este fornecedor"} já foi confirmada
              (ficheiro «{confirmedDuplicate.file_name}»). Não é possível confirmá-la outra vez — anule este rascunho.
            </span>
          </div>
        )}
        {!readonly && !confirmedDuplicate && draftDuplicate && (
          <div className="mb-4 flex items-center gap-2 rounded-xl bg-warning/15 p-3 text-sm text-warning-foreground">
            <AlertCircle className="size-5 shrink-0" />
            Existe outro rascunho com o mesmo n.º de fatura (ficheiro «{draftDuplicate.file_name}»). Confirme apenas um deles.
          </div>
        )}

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
                        {!it.product_id ? (
                          <Button type="button" variant="outline" size="sm" className="mt-1 h-9 gap-1" onClick={() => setCreatingFor(it)}>
                            <Plus className="size-4" /> Criar produto
                          </Button>
                        ) : it.match_source === "memoria" && items.find((x) => x.id === it.id)?.product_id === it.product_id ? (
                          <span className="mt-1 inline-flex items-center gap-1 text-xs text-muted-foreground">
                            <Sparkles className="size-3.5" /> Como na última fatura deste fornecedor
                          </span>
                        ) : null}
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
                disabled={confirming || confirmedWithoutProduct || !!confirmedDuplicate || nifInvalid || (isNewSupplier && !newSupplierName.trim()) || editedItems.every((it) => it.status !== "confirmado") || (confirmedWithProduct.length > 0 && (!haccp.signed || (anyRefrigerated && !haccp.tempUnknown && !haccp.temperature.trim())))}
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
      {creatingFor ? (
        <CreateProductDialog
          item={creatingFor}
          onClose={() => setCreatingFor(null)}
          onCreated={(productId) => {
            updateItem(creatingFor.id, { product_id: productId, status: "confirmado" });
            setCreatingFor(null);
          }}
        />
      ) : null}
    </div>
  );
}

/** Cria um produto a partir de uma linha da fatura (nome e unidade de compra pré-preenchidos). */
function CreateProductDialog({
  item,
  onClose,
  onCreated,
}: {
  item: InvoiceItemWithProduct;
  onClose: () => void;
  onCreated: (productId: string) => void;
}) {
  const queryClient = useQueryClient();
  const warehouses = useQuery(warehousesQuery);
  const [name, setName] = useState(item.description.trim());
  const [warehouseId, setWarehouseId] = useState("");
  const [purchaseUnit, setPurchaseUnit] = useState(item.unit?.trim() || "caixa");
  const [factor, setFactor] = useState("1");
  const [stockUnit, setStockUnit] = useState("unidade");
  const [refrigerated, setRefrigerated] = useState(false);
  const [requiresLot, setRequiresLot] = useState(false);
  const [requiresExpiry, setRequiresExpiry] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!warehouseId && warehouses.data?.length) setWarehouseId(warehouses.data[0]!.id);
  }, [warehouses.data, warehouseId]);

  const save = async () => {
    if (!name.trim() || !warehouseId) return;
    setSaving(true);
    try {
      const { data, error } = await supabase
        .from("products")
        .insert({
          name: name.trim(),
          warehouse_id: warehouseId,
          purchase_unit: purchaseUnit.trim() || "caixa",
          stock_unit: stockUnit.trim() || "unidade",
          consumption_unit: stockUnit.trim() || "unidade",
          purchase_to_stock: Math.max(0.0001, toNum(factor, 1)),
          refrigerated,
          requires_lot: requiresLot,
          requires_expiry: requiresExpiry,
        })
        .select("id")
        .single();
      if (error) throw error;
      await queryClient.invalidateQueries({ queryKey: ["products"] });
      toast.success(`Produto «${name.trim()}» criado`);
      onCreated(data.id);
    } catch (err) {
      toast.error(errorMessage(err, "Erro ao criar produto"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Criar produto</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-muted-foreground">Linha da fatura: «{item.description}»</p>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <TextField label="Nome do produto" value={name} onChange={setName} />
          </div>
          <NativeSelect
            label="Armazém"
            value={warehouseId}
            onChange={setWarehouseId}
            options={(warehouses.data ?? []).map((w) => ({ value: w.id, label: w.name }))}
          />
          <TextField label="Unidade de compra" value={purchaseUnit} onChange={setPurchaseUnit} />
          <TextField label="Unidades de stock por unidade de compra" value={factor} onChange={setFactor} inputMode="decimal" />
          <TextField label="Unidade de stock" value={stockUnit} onChange={setStockUnit} />
        </div>
        <div className="space-y-2">
          {(
            [
              ["Refrigerado", refrigerated, setRefrigerated],
              ["Exige lote", requiresLot, setRequiresLot],
              ["Exige validade", requiresExpiry, setRequiresExpiry],
            ] as const
          ).map(([label, value, set]) => (
            <Label key={label} className="flex items-center gap-2 text-base font-normal">
              <Checkbox checked={value} onCheckedChange={(c) => set(c === true)} />
              {label}
            </Label>
          ))}
        </div>
        <p className="text-sm text-muted-foreground">Pode completar o resto (categoria, stock mínimo, foto) em Produtos.</p>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="button" onClick={save} disabled={saving || !name.trim() || !warehouseId}>
            {saving ? <Loader2 className="size-4 animate-spin" /> : <Plus className="size-4" />}
            Criar e associar
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
