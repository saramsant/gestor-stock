/**
 * Leitura de códigos QR no browser (jsQR — funciona em todos os browsers, incluindo iPhone).
 */
import jsQR from "jsqr";

/** Procura um QR num canvas/imagem já desenhada. */
export function decodeQrFromImageData(img: ImageData, thorough = false): string | null {
  const r = jsQR(img.data, img.width, img.height, { inversionAttempts: thorough ? "attemptBoth" : "dontInvert" });
  return r?.data ?? null;
}

async function loadBitmap(file: Blob): Promise<ImageBitmap | HTMLImageElement> {
  if (typeof createImageBitmap === "function") {
    try {
      return await createImageBitmap(file, { imageOrientation: "from-image" } as ImageBitmapOptions);
    } catch {
      /* segue para <img> */
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function draw(src: ImageBitmap | HTMLImageElement, maxDim: number) {
  const w = "naturalWidth" in src ? src.naturalWidth : src.width;
  const h = "naturalHeight" in src ? src.naturalHeight : src.height;
  const scale = Math.min(1, maxDim / Math.max(w, h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("Canvas indisponível");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(src, 0, 0, canvas.width, canvas.height);
  return { canvas, ctx };
}

/**
 * Procura o QR numa fotografia. Tenta vários tamanhos (um QR pequeno numa
 * foto grande lê-se melhor em alta resolução; uma foto desfocada, em baixa).
 */
export async function decodeQrFromFile(file: Blob): Promise<string | null> {
  const src = await loadBitmap(file);
  for (const maxDim of [2000, 3200, 1200, 800]) {
    const { canvas, ctx } = draw(src, maxDim);
    const found = decodeQrFromImageData(ctx.getImageData(0, 0, canvas.width, canvas.height), true);
    if (found) return found;
  }
  return null;
}

/** Reduz a fotografia para envio/arquivo (JPEG, lado maior ≤ maxDim). */
export async function shrinkImage(file: Blob, maxDim = 2400, quality = 0.85): Promise<Blob> {
  const src = await loadBitmap(file);
  const { canvas } = draw(src, maxDim);
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Não foi possível processar a imagem"))), "image/jpeg", quality),
  );
}

/**
 * Procura o QR nas primeiras páginas de um PDF (o QR da AT costuma estar na
 * primeira ou na última página). As páginas são desenhadas no aparelho com pdf.js.
 */
export async function decodeQrFromPdf(data: ArrayBuffer, maxPages = 3): Promise<string | null> {
  const pdfjs = await import("pdfjs-dist");
  const { default: workerUrl } = await import("pdfjs-dist/build/pdf.worker.min.mjs?url");
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
  const doc = await pdfjs.getDocument({ data: new Uint8Array(data) }).promise;
  try {
    const pages = [...new Set([1, doc.numPages, 2, 3])].filter((n) => n >= 1 && n <= doc.numPages).slice(0, maxPages);
    for (const n of pages) {
      const page = await doc.getPage(n);
      const base = page.getViewport({ scale: 1 });
      // ~2000 px de largura: um QR pequeno no canto continua legível.
      const viewport = page.getViewport({ scale: Math.min(4, 2000 / base.width) });
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) continue;
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport }).promise;
      page.cleanup();
      const found = decodeQrFromImageData(ctx.getImageData(0, 0, canvas.width, canvas.height), true);
      if (found) return found;
    }
    return null;
  } finally {
    await doc.destroy();
  }
}
