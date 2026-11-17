/**
 * Converte as primeiras páginas de um PDF em imagens JPEG (base64, sem prefixo data:),
 * no próprio aparelho. Usado como plano B quando a IA não aceita o PDF diretamente.
 */
export async function pdfToJpegPages(data: ArrayBuffer, maxPages = 5, targetWidth = 1600): Promise<string[]> {
  const pdfjs = await import("pdfjs-dist");
  const { default: workerUrl } = await import("pdfjs-dist/build/pdf.worker.min.mjs?url");
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

  const doc = await pdfjs.getDocument({ data: new Uint8Array(data) }).promise;
  const pages: string[] = [];
  try {
    for (let i = 1; i <= Math.min(doc.numPages, maxPages); i++) {
      const page = await doc.getPage(i);
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: Math.min(3, targetWidth / base.width) });
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas indisponível");
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport }).promise;
      pages.push(canvas.toDataURL("image/jpeg", 0.82).split(",")[1] ?? "");
      page.cleanup();
    }
  } finally {
    await doc.destroy();
  }
  return pages.filter(Boolean);
}
