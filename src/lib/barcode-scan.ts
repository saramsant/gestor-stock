/**
 * Leitura de códigos de barras (EAN-13, EAN-8, UPC, Code 128/39, ITF) a partir de um canvas.
 * Usa o leitor nativo do browser (BarcodeDetector) quando existe; senão, o ZXing em JavaScript
 * (iPhone/Safari e Firefox não têm leitor nativo).
 */

const NATIVE_FORMATS = ["ean_13", "ean_8", "upc_a", "upc_e", "code_128", "code_39", "itf"];

type Reader = (canvas: HTMLCanvasElement) => Promise<string | null>;

type NativeDetector = { detect: (src: CanvasImageSource) => Promise<Array<{ rawValue: string }>> };
type NativeDetectorCtor = {
  new (opts: { formats: string[] }): NativeDetector;
  getSupportedFormats: () => Promise<string[]>;
};

export async function createBarcodeReader(): Promise<Reader> {
  const Native = (globalThis as unknown as { BarcodeDetector?: NativeDetectorCtor }).BarcodeDetector;
  if (Native) {
    try {
      const supported = await Native.getSupportedFormats();
      const formats = NATIVE_FORMATS.filter((f) => supported.includes(f));
      if (formats.length) {
        const detector = new Native({ formats });
        return async (canvas) => {
          const found = await detector.detect(canvas);
          return found[0]?.rawValue ?? null;
        };
      }
    } catch {
      /* segue para o ZXing */
    }
  }

  const zx = await import("@zxing/library");
  const hints = new Map<unknown, unknown>();
  hints.set(zx.DecodeHintType.POSSIBLE_FORMATS, [
    zx.BarcodeFormat.EAN_13,
    zx.BarcodeFormat.EAN_8,
    zx.BarcodeFormat.UPC_A,
    zx.BarcodeFormat.UPC_E,
    zx.BarcodeFormat.CODE_128,
    zx.BarcodeFormat.CODE_39,
    zx.BarcodeFormat.ITF,
  ]);
  hints.set(zx.DecodeHintType.TRY_HARDER, true);
  const reader = new zx.MultiFormatReader();
  reader.setHints(hints as Map<never, never>);

  return async (canvas) => {
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    const { data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const lum = new Uint8ClampedArray(width * height);
    for (let i = 0, j = 0; j < lum.length; i += 4, j++) {
      lum[j] = (data[i]! * 299 + data[i + 1]! * 587 + data[i + 2]! * 114) / 1000;
    }
    try {
      const bitmap = new zx.BinaryBitmap(new zx.HybridBinarizer(new zx.RGBLuminanceSource(lum, width, height)));
      return reader.decodeWithState(bitmap).getText();
    } catch {
      return null; // nenhum código neste fotograma
    } finally {
      reader.reset();
    }
  };
}

/** Código sem espaços e sem zeros à esquerda (UPC-A «012345…» = EAN-13 «0012345…»). Igual a `normalize_barcode` na BD. */
export function normalizeBarcode(code: string | null | undefined): string {
  return (code ?? "").replace(/\s/g, "").replace(/^0+/, "");
}

export function findByBarcode<T extends { barcode: string | null }>(items: T[], code: string): T | undefined {
  const n = normalizeBarcode(code);
  if (!n) return undefined;
  return items.find((p) => p.barcode && normalizeBarcode(p.barcode) === n);
}

/** Parece um código lido por um leitor (só dígitos, 8 a 14). */
export const looksLikeBarcode = (s: string) => /^\d{8,14}$/.test(s.trim());
