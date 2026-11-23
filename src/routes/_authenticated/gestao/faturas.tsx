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
  QrCode,
  Camera,
  ShieldCheck,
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
import { cn } from "@/lib/utils";
import { formatQty } from "@/components/app/exit-ui";
import { HaccpBlock, emptyHaccp, haccpToInput, isSigned } from "@/components/app/HaccpBlock";
import { DEFAULT_HACCP_LIMITS, evaluateHaccp, type Finding } from "@/lib/haccp";
import { appSettingsQuery, invoicesQuery, invoiceDetailQuery, productsQuery, suppliersQuery, warehousesQuery, type InvoiceItemWithProduct, type ProductWithStock, type Supplier } from "@/lib/queries";
import { createInvoice, extractInvoice, confirmInvoice, cancelInvoice, type ExtractInvoiceResult } from "@/lib/invoice.functions";
import { QrScanner } from "@/components/app/QrScanner";
import { UnitSelect } from "@/components/app/UnitSelect";
import { canonicalUnit, unitLabel } from "@/lib/units";
import { useStepUp } from "@/components/app/StepUpDialog";
import { decodeQrFromFile, decodeQrFromPdf, shrinkImage } from "@/lib/qr-scan";
import { crossCheck, documentLabel, parseAtQr, validateAtQr, type AtQrData } from "@/lib/at-qr";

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

const NEW_SUPPLIER = "__novo__";

function reportExtraction(res: ExtractInvoiceResult) {
  toast.success(`Linhas lidas pelo Claude: ${res.itemCount}`);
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

const blobToBase64 = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(((reader.result as string | null) ?? "").split(",")[1] ?? "");
    reader.onerror = () => reject(new Error("Erro ao ler a fotografia"));
    reader.readAsDataURL(blob);
  });

const isAtQr = (text: string) => parseAtQr(text) !== null;

function InvoicesPage() {
  const queryClient = useQueryClient();
  const invoices = useQuery(invoicesQuery);
  const products = useQuery(productsQuery());
  const suppliers = useQuery(suppliersQuery);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  /** QR lido pela câmara, à espera de fotografia (ou de «continuar sem foto»). */
  const [pendingQr, setPendingQr] = useState<string | null>(null);
  /** Câmara (fotografia) e ficheiro (PDF ou imagem): dois inputs, porque `capture` impede escolher PDFs. */
  const photoRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const doCreate = useServerFn(createInvoice);
  const doExtract = useServerFn(extractInvoice);

  /** Cria a fatura a partir do QR e/ou da fotografia e, havendo foto nova, lê as linhas com IA. */
  const submit = async (file: File | null, qrFromCamera: string | null) => {
    try {
      let qrRaw = qrFromCamera;
      let payload: { fileName: string; contentType: string; fileBase64: string } | null = null;
      if (file) {
        const isPdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name);
        if (!isPdf && !file.type.startsWith("image/")) {
          toast.error("Use um PDF ou uma fotografia da fatura (JPEG, PNG ou WebP)");
          return;
        }
        if (file.size > 10 * 1024 * 1024 && isPdf) {
          toast.error("PDF demasiado grande (máx. 10 MB)");
          return;
        }
        if (!qrRaw) {
          setBusy(isPdf ? "A procurar o código QR no PDF…" : "A procurar o código QR na fotografia…");
          const found = await (isPdf ? decodeQrFromPdf(await file.arrayBuffer()) : decodeQrFromFile(file)).catch((e) => {
            console.error(e);
            return null;
          });
          if (found && isAtQr(found)) qrRaw = found;
          else toast.warning("Não foi encontrado o código QR da AT. Os dados serão lidos pelo Claude — confirme NIF, n.º, data e total.", { duration: 9000 });
        }
        if (isPdf) {
          payload = { fileName: file.name || "fatura.pdf", contentType: "application/pdf", fileBase64: await blobToBase64(file) };
        } else {
          setBusy("A preparar a fotografia…");
          const small = await shrinkImage(file);
          payload = { fileName: file.name || "fatura.jpg", contentType: "image/jpeg", fileBase64: await blobToBase64(small) };
        }
      }

      setBusy("A guardar a fatura…");
      const res = await doCreate({ data: { file: payload, qrRaw } });
      await queryClient.invalidateQueries({ queryKey: ["invoices"] });

      if (res.existing?.reason === "ficheiro") {
        toast.warning(`Este ficheiro já foi carregado («${res.existing.fileName}»). A abrir essa fatura.`, { duration: 8000 });
      } else if (res.existing?.status === "confirmada") {
        toast.error(`Esta fatura já foi confirmada («${res.existing.fileName}»). A abrir a fatura existente.`, { duration: 9000 });
      } else if (res.existing) {
        toast.info("Esta fatura já estava em rascunho. A abrir.");
      } else if (qrRaw) {
        toast.success("Código QR lido: dados oficiais da fatura preenchidos.");
      }

      if (res.shouldExtract) {
        setBusy("O Claude está a ler as linhas de produtos…");
        try {
          reportExtraction(await doExtract({ data: { invoiceId: res.invoiceId } }));
        } catch (err) {
          console.error(err);
          toast.error(`A leitura das linhas falhou: ${errorMessage(err, "erro desconhecido")}. Pode tentar «Reler linhas» ou adicioná-las à mão.`, { duration: 10000 });
        }
        await queryClient.invalidateQueries({ queryKey: ["invoices"] });
      }
      setSelectedId(res.invoiceId);
    } catch (err) {
      console.error(err);
      toast.error(errorMessage(err, "Erro ao registar a fatura"));
    } finally {
      setBusy(null);
      setPendingQr(null);
      if (fileRef.current) fileRef.current.value = "";
      if (photoRef.current) photoRef.current.value = "";
    }
  };

  const handleFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) void submit(file, pendingQr);
  };

  const pending = pendingQr ? parseAtQr(pendingQr) : null;

  return (
    <div>
      <PageHeader title="Faturas" description="Carregue o PDF ou fotografe a fatura: o código QR dá os dados oficiais e o Claude lê as linhas de produtos. Confira e confirme as entradas de stock." />

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <input ref={photoRef} type="file" accept="image/jpeg,image/png,image/webp" capture="environment" className="hidden" onChange={handleFile} aria-label="Fotografia da fatura" />
        <input ref={fileRef} type="file" accept="application/pdf,image/jpeg,image/png,image/webp" className="hidden" onChange={handleFile} aria-label="PDF ou imagem da fatura" />
        <Button type="button" className="h-12 gap-2 text-base" onClick={() => fileRef.current?.click()} disabled={!!busy}>
          {busy ? <Loader2 className="size-5 animate-spin" /> : <FileText className="size-5" />}
          Carregar PDF da fatura
        </Button>
        <Button type="button" variant="outline" className="h-12 gap-2 text-base" onClick={() => setScanning(true)} disabled={!!busy}>
          <QrCode className="size-5" />
          Ler QR com a câmara
        </Button>
        <Button type="button" variant="outline" className="h-12 gap-2 text-base" onClick={() => photoRef.current?.click()} disabled={!!busy}>
          <Camera className="size-5" />
          Fotografar fatura
        </Button>
        <p className="text-sm text-muted-foreground">{busy ?? "PDF ou foto até 10 MB."}</p>
      </div>

      <QrScanner
        open={scanning}
        onClose={() => setScanning(false)}
        accept={isAtQr}
        title="Ler código QR da fatura"
        hint="Aponte para o código QR da AT (junto ao ATCUD, normalmente no fim da fatura)."
        onResult={(text) => {
          setScanning(false);
          setPendingQr(text);
        }}
      />

      <Dialog open={!!pendingQr && !busy} onOpenChange={(o) => !o && setPendingQr(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Código QR lido</DialogTitle>
          </DialogHeader>
          {pending ? (
            <div className="space-y-1 rounded-xl bg-secondary/50 p-3 text-sm">
              <p>
                <strong>{documentLabel(pending.documentType)} {pending.number}</strong>
              </p>
              <p>NIF do fornecedor: {pending.issuerNif}</p>
              <p>Data: {pending.date ?? "—"} · Total: {pending.total != null ? formatMoney(pending.total) : "—"}</p>
            </div>
          ) : null}
          <p className="text-sm text-muted-foreground">Junte agora o PDF ou uma fotografia da fatura para o Claude ler as linhas de produtos, ou continue e introduza as linhas à mão.</p>
          <div className="flex flex-col gap-2">
            <Button type="button" className="h-12 gap-2" onClick={() => photoRef.current?.click()}>
              <Camera className="size-5" /> Fotografar a fatura
            </Button>
            <Button type="button" variant="outline" className="h-12 gap-2" onClick={() => fileRef.current?.click()}>
              <FileText className="size-5" /> Escolher o PDF
            </Button>
            <Button type="button" variant="outline" className="h-12" onClick={() => void submit(null, pendingQr)}>
              Continuar sem fotografia
            </Button>
          </div>
        </DialogContent>
      </Dialog>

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
                  {inv.accounting_export_id ? <Badge variant="outline">Enviada à contabilidade</Badge> : null}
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
  const { confirmWithCode, stepUpDialog } = useStepUp();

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
    const qrNif = (invoice.qr_data as AtQrData | null)?.issuerNif;
    setSupplierId(invoice.supplier_id ?? (extractedName || qrNif ? NEW_SUPPLIER : ""));
    setNewSupplierName(extractedName);
    setNewSupplierNif(qrNif ?? extracted.supplier_nif?.trim() ?? "");
    setInvoiceNumber(invoice.invoice_number ?? "");
    setInvoiceDate(invoice.invoice_date ?? "");
    setTotalAmount(invoice.total_amount?.toString() ?? "");
  }, [invoice?.id, invoice?.supplier_id, invoice?.invoice_number, invoice?.invoice_date, invoice?.total_amount, invoice?.updated_at]);

  // Linhas novas vindas do servidor entram; as que já estavam mantêm as alterações locais.
  useEffect(() => {
    setEditedItems((prev) => items.map((it) => prev.find((p) => p.id === it.id) ?? it));
  }, [items.map((i) => i.id).join(",")]);

  // Código QR da AT: dados oficiais e validações.
  const qr = (invoice?.qr_data ?? null) as AtQrData | null;
  const qrCheck = qr ? validateAtQr(qr) : null;
  const lineTotal = (it: InvoiceItemWithProduct) =>
    it.total_price != null ? Number(it.total_price) : it.unit_price != null ? Number(it.unit_price) * Number(it.quantity) : null;
  const aiTotal = (invoice?.extracted_json as { total_amount?: number | null } | null)?.total_amount ?? null;
  const qrCross = qr
    ? crossCheck(
        qr,
        editedItems.filter((it) => it.status !== "ignorado").map((it) => ({ total: lineTotal(it) })),
        aiTotal,
      )
    : [];

  const isNewSupplier = supplierId === NEW_SUPPLIER;
  const nifInvalid = isNewSupplier && newSupplierNif.trim() !== "" && !isValidNif(newSupplierNif);
  // Fornecedor escolhido com NIF diferente do QR.
  const chosenSupplier = suppliers.find((x) => x.id === supplierId);
  const supplierNifMismatch =
    !!qr && !!chosenSupplier?.nif && normalizeNif(chosenSupplier.nif) !== normalizeNif(qr.issuerNif);

  // Fatura com o mesmo n.º e fornecedor (ou NIF) já carregada.
  const dupNif = isNewSupplier && newSupplierNif.trim() ? normalizeNif(newSupplierNif) : null;
  const realSupplierId = supplierId && !isNewSupplier ? supplierId : null;

  // Produtos que este fornecedor costuma vender (memória das faturas anteriores).
  const usual = useQuery({
    queryKey: ["supplier-usual-products", realSupplierId],
    enabled: !!realSupplierId,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("supplier_product_aliases")
        .select("product_id, times_used")
        .eq("supplier_id", realSupplierId!)
        .order("times_used", { ascending: false });
      if (error) throw error;
      return [...new Set((data ?? []).map((a) => a.product_id))];
    },
  });
  const usualIds = usual.data ?? [];
  const usualProducts = usualIds.map((id) => products.find((p) => p.id === id)).filter((p): p is ProductWithStock => !!p);
  const [addingLine, setAddingLine] = useState(false);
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
  const settings = useQuery(appSettingsQuery);
  const limits = settings.data ?? DEFAULT_HACCP_LIMITS;
  const confirmedWithProduct = editedItems.filter((it) => it.status === "confirmado" && it.product_id);
  const anyRefrigerated = confirmedWithProduct.some((it) => products.find((p) => p.id === it.product_id)?.refrigerated);
  const findings = useMemo(() => {
    const temp = haccp.tempUnknown ? null : haccp.temperature.trim() ? toNum(haccp.temperature) : null;
    const seen = new Set<string>();
    const out: Finding[] = [];
    for (const it of confirmedWithProduct) {
      const p = products.find((x) => x.id === it.product_id);
      for (const f of evaluateHaccp({ refrigerated: !!p?.refrigerated, transportTemperature: temp, temperatureUnknown: haccp.tempUnknown, packagingStatus: haccp.packaging, expiryDate: it.expiry_date ?? null }, limits)) {
        const key = f.type + f.description;
        if (!seen.has(key)) {
          seen.add(key);
          out.push(f);
        }
      }
    }
    return out;
  }, [confirmedWithProduct.map((i) => `${i.id}:${i.product_id}:${i.expiry_date}`).join(","), haccp.temperature, haccp.tempUnknown, haccp.packaging, products, limits]);

  /**
   * Unidade da linha: a de compra ou a de stock do produto. Se a fatura disser
   * outra coisa («CX», «un», nada), escolhe a que lhe corresponde; na dúvida, a de stock.
   */
  const lineUnit = (it: InvoiceItemWithProduct) => {
    const p = products.find((x) => x.id === it.product_id);
    if (!p) return it.unit;
    if (it.unit === p.purchase_unit || it.unit === p.stock_unit) return it.unit;
    const c = canonicalUnit(it.unit);
    if (c && c === canonicalUnit(p.purchase_unit)) return p.purchase_unit;
    return p.stock_unit;
  };

  const updateItem = (id: string, patch: Partial<InvoiceItemWithProduct>) => {
    setEditedItems((prev) => prev.map((it) => (it.id === id ? { ...it, ...patch } : it)));
  };

  const handleExtract = async () => {
    if (editedItems.length > 0 && !confirm("Reler as linhas com o Claude substitui as linhas atuais (e as alterações feitas). Continuar?")) return;
    setExtracting(true);
    try {
      const res = await doExtract({ data: { invoiceId } });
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

  /** Linha nova, para introduzir à mão (ex.: fatura lida só pelo QR). */
  const handleAddLine = async () => {
    setAddingLine(true);
    try {
      const { error } = await supabase
        .from("invoice_items")
        .insert({ invoice_id: invoiceId, description: "", quantity: 1, unit: "unidade", status: "pendente" });
      if (error) throw error;
      await queryClient.invalidateQueries({ queryKey: ["invoices", invoiceId] });
    } catch (err) {
      toast.error(errorMessage(err, "Não foi possível adicionar a linha"));
    } finally {
      setAddingLine(false);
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
            description: it.description.trim() || products.find((p) => p.id === it.product_id)?.name || "Linha",
            quantity: Number(it.quantity),
            unit: lineUnit(it),
            // Unidade escolhida no ecrã, explícita para o servidor (compra = multiplica pelo fator).
            unitKind: (() => {
              const p = products.find((x) => x.id === it.product_id);
              return p && lineUnit(it) === p.purchase_unit ? ("purchase" as const) : ("stock" as const);
            })(),
            unitPrice: it.unit_price != null ? Number(it.unit_price) : null,
            totalPrice: it.total_price != null ? Number(it.total_price) : null,
            lot: it.lot ?? null,
            expiryDate: it.expiry_date ?? null,
            status: it.status as "pendente" | "ignorado" | "confirmado",
          })),
          haccp: confirmedWithProduct.length > 0 ? haccpToInput(haccp) : null,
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
      const msg = err instanceof Error && err.message ? err.message : "Erro ao confirmar fatura";
      if (/PIN|assinatura/i.test(msg)) setHaccp((h) => ({ ...h, pin: "" }));
      toast.error(msg);
    } finally {
      setConfirming(false);
    }
  };

  const handleCancel = async () => {
    const wasConfirmed = invoice?.status === "confirmada";
    if (
      !confirm(
        wasConfirmed
          ? "Tem a certeza que pretende anular esta fatura? As entradas de stock serão estornadas (ficam registadas no histórico de movimentos)."
          : "Descartar este rascunho de fatura?",
      )
    )
      return;
    // Anular uma fatura confirmada estorna stock: exige o código enviado por WhatsApp.
    const stepUpId = wasConfirmed ? await confirmWithCode("cancel_invoice") : null;
    if (wasConfirmed && !stepUpId) return;
    setCancelling(true);
    try {
      let res = await doCancel({ data: { invoiceId, stepUpId } });
      if (!res.ok) {
        // A anulação deixaria stock negativo (já saíram produtos desta fatura): pedir confirmação explícita.
        const list = res.negative.map((n) => `• ${n.product}: fica com ${formatQty(n.after)} ${n.unit}`).join("\n");
        const accepted = confirm(
          `Anular esta fatura deixa stock negativo:\n${list || res.message}\n\nIsto acontece quando já saíram produtos desta fatura. O stock fica negativo até haver nova entrada ou acerto de inventário.\n\nAnular na mesma?`,
        );
        if (!accepted) {
          toast.info("Anulação cancelada");
          return;
        }
        res = await doCancel({ data: { invoiceId, stepUpId, acceptNegative: true } });
        if (!res.ok) throw new Error(res.message);
      }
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
            <TextField label="N.º fatura" value={invoiceNumber} onChange={setInvoiceNumber} disabled={readonly || !!qr} />
            <TextField label="Data" type="date" value={invoiceDate} onChange={setInvoiceDate} disabled={readonly || !!qr} />
            <TextField label="Total (€)" value={totalAmount} onChange={setTotalAmount} disabled={readonly || !!qr} inputMode="decimal" />
          </div>
          {supplierNifMismatch && !readonly ? (
            <p className="mt-2 text-sm text-destructive">
              O fornecedor escolhido tem o NIF {chosenSupplier?.nif}, mas o código QR indica {qr?.issuerNif}. Escolha o fornecedor certo.
            </p>
          ) : null}

          {isNewSupplier && !readonly && (
            <div className="mt-4 grid gap-4 rounded-xl bg-secondary/50 p-3 sm:grid-cols-2">
              <TextField label="Nome do fornecedor novo" value={newSupplierName} onChange={setNewSupplierName} />
              <div>
                <TextField label="NIF" value={newSupplierNif} onChange={setNewSupplierNif} inputMode="numeric" disabled={!!qr} />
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

        {qr ? (
          <div className="mb-4 rounded-2xl border p-4 text-sm" data-testid="qr-box">
            <p className="mb-1 flex items-center gap-2 font-semibold">
              <ShieldCheck className="size-5 text-success" /> Dados oficiais do código QR da AT
            </p>
            <p className="text-muted-foreground">
              {documentLabel(qr.documentType)} {qr.number} · NIF do fornecedor {qr.issuerNif}
              {qr.buyerNif ? ` · NIF do adquirente ${qr.buyerNif}` : ""}
              {qr.atcud ? ` · ATCUD ${qr.atcud}` : ""}
            </p>
            {!readonly
              ? [...(qrCheck?.errors ?? []).map((m) => ["erro", m] as const), ...[...(qrCheck?.warnings ?? []), ...qrCross].map((m) => ["aviso", m] as const)].map(([kind, m]) => (
                  <p key={m} className={cn("mt-2 flex items-start gap-2", kind === "erro" ? "text-destructive" : "text-warning-foreground")}>
                    <AlertCircle className="mt-0.5 size-4 shrink-0" /> {m}
                  </p>
                ))
              : null}
          </div>
        ) : !readonly ? (
          <div className="mb-4 flex items-center gap-2 rounded-xl bg-warning/15 p-3 text-sm text-warning-foreground">
            <AlertCircle className="size-5 shrink-0" />
            Fatura sem código QR lido: confirme com o papel o fornecedor, o NIF, o n.º, a data e o total.
          </div>
        ) : null}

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
                          {usualProducts.length ? (
                            <optgroup label="Habituais deste fornecedor">
                              {usualProducts.map((p) => (
                                <option key={p.id} value={p.id}>{`${p.name} (${p.warehouse.name})`}</option>
                              ))}
                            </optgroup>
                          ) : null}
                          <optgroup label="Todos os produtos">
                            {products.filter((p) => !usualIds.includes(p.id)).map((p) => (
                              <option key={p.id} value={p.id}>{`${p.name} (${p.warehouse.name})`}</option>
                            ))}
                          </optgroup>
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
                        ) : (it.match_source === "memoria" || it.match_source === "codigo_barras") &&
                          items.find((x) => x.id === it.id)?.product_id === it.product_id ? (
                          <span className="mt-1 inline-flex items-center gap-1 text-xs text-muted-foreground">
                            <Sparkles className="size-3.5" />
                            {it.match_source === "codigo_barras" ? `Associado pelo código de barras ${it.barcode ?? ""}` : "Como na última fatura deste fornecedor"}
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
                    <LineUnitCell
                      item={it}
                      product={products.find((p) => p.id === it.product_id)}
                      rawUnit={items.find((x) => x.id === it.id)?.unit ?? null}
                      value={lineUnit(it)}
                      readonly={readonly}
                      onChange={(unit) => updateItem(it.id, { unit })}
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
          {editedItems.length === 0 ? (
            <p className="p-4 text-center text-muted-foreground">Sem linhas. Adicione as linhas de produtos da fatura.</p>
          ) : null}
        </div>
        {!readonly ? (
          <Button type="button" variant="outline" className="mt-2 h-11 gap-2" onClick={handleAddLine} disabled={addingLine}>
            {addingLine ? <Loader2 className="size-4 animate-spin" /> : <Plus className="size-4" />}
            Adicionar linha
          </Button>
        ) : null}

        {!readonly && confirmedWithProduct.length > 0 && (
          <div className="mt-4">
            <HaccpBlock state={haccp} onChange={setHaccp} refrigerated={anyRefrigerated} findings={findings} maxTemp={limits.refrigeratedMaxTemp} />
          </div>
        )}

        <div className="mt-4 flex flex-wrap gap-3">
          {!readonly && (
            <>
              {invoice.file_path ? (
                <Button type="button" variant="outline" className="h-12 gap-2" onClick={handleExtract} disabled={extracting}>
                  {extracting ? <Loader2 className="size-5 animate-spin" /> : <RefreshCw className="size-5" />}
                  Reler linhas (Claude)
                </Button>
              ) : null}
              <Button
                type="button"
                className="h-12 gap-2"
                onClick={handleConfirm}
                disabled={confirming || confirmedWithoutProduct || !!confirmedDuplicate || !!qrCheck?.errors.length || supplierNifMismatch || nifInvalid || (isNewSupplier && !newSupplierName.trim()) || editedItems.every((it) => it.status !== "confirmado") || (confirmedWithProduct.length > 0 && (!isSigned(haccp) || (anyRefrigerated && !haccp.tempUnknown && !haccp.temperature.trim())))}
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
            <>
              <Badge variant="default" className="h-12 px-4 text-base">
                <Check className="mr-2 size-4" /> Confirmada
              </Badge>
              {invoice.accounting_export_id ? (
                <p className="text-sm text-muted-foreground">
                  Enviada para a contabilidade: já não pode ser anulada. Correções fazem-se com uma nota de crédito do fornecedor.
                </p>
              ) : (
                <Button type="button" variant="destructive" className="h-12 gap-2" onClick={handleCancel} disabled={cancelling}>
                  {cancelling ? <Loader2 className="size-5 animate-spin" /> : <X className="size-5" />}
                  Anular
                </Button>
              )}
            </>
          )}
          {isCancelled && (
            <Badge variant="outline" className="h-12 px-4 text-base">
              Anulada
            </Badge>
          )}
        </div>
      </div>
      {stepUpDialog}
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

/** Unidade da linha da fatura: escolha entre a unidade de compra e a de stock do produto. */
function LineUnitCell({
  item,
  product,
  rawUnit,
  value,
  readonly,
  onChange,
}: {
  item: InvoiceItemWithProduct;
  product: ProductWithStock | undefined;
  rawUnit: string | null;
  value: string;
  readonly: boolean;
  onChange: (unit: string) => void;
}) {
  if (!product || readonly) return <span className="text-sm">{item.unit || "—"}</span>;
  const factor = Number(product.purchase_to_stock) || 1;
  const isPurchase = value === product.purchase_unit && product.purchase_unit !== product.stock_unit;
  return (
    <div className="space-y-1">
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-label="Unidade"
        className="h-10 w-full min-w-28 rounded-md border border-input bg-background px-2 text-sm outline-none focus:ring-1 focus:ring-ring"
      >
        <option value={product.purchase_unit}>{product.purchase_unit} (compra)</option>
        {product.stock_unit !== product.purchase_unit ? <option value={product.stock_unit}>{product.stock_unit} (stock)</option> : null}
      </select>
      {isPurchase && factor !== 1 ? (
        <p className="text-xs text-muted-foreground">
          = {formatQty(Number(item.quantity) * factor)} {product.stock_unit} em stock
        </p>
      ) : null}
      {rawUnit && rawUnit !== value ? <p className="text-xs text-muted-foreground">Na fatura: «{rawUnit}»</p> : null}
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
  const [purchaseUnit, setPurchaseUnit] = useState(canonicalUnit(item.unit) ?? "caixa");
  const [factor, setFactor] = useState("1");
  const [stockUnit, setStockUnit] = useState("unidade");
  const sameUnit = purchaseUnit === stockUnit;
  const [barcode, setBarcode] = useState(item.barcode ?? "");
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
          purchase_to_stock: sameUnit ? 1 : Math.max(0.0001, toNum(factor, 1)),
          barcode: barcode.trim() || null,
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
      const msg = errorMessage(err, "Erro ao criar produto");
      toast.error(/products_barcode_unique/.test(msg) ? "Este código de barras já pertence a outro produto." : msg);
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
          <UnitSelect label="Unidade de compra" hint={item.unit ? `Na fatura: «${item.unit}»` : "Como vem na fatura"} value={purchaseUnit} onChange={setPurchaseUnit} />
          <UnitSelect label="Unidade de stock" hint="Como é contado e dado de baixa" value={stockUnit} onChange={setStockUnit} />
          {!sameUnit ? (
            <TextField
              label={`1 ${unitLabel(purchaseUnit).toLowerCase()} = quantas ${unitLabel(stockUnit).toLowerCase()}?`}
              value={factor}
              onChange={setFactor}
              inputMode="decimal"
            />
          ) : null}
          <TextField label="Código de barras" value={barcode} onChange={setBarcode} inputMode="numeric" hint={item.barcode ? "Lido na fatura" : "Opcional"} />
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
