import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

const ALLOWED = ["image/png", "image/jpeg", "image/webp"];

/** Carrega a foto de um produto (só responsável — políticas do bucket). Substitui a anterior. */
export const uploadProductPhoto = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { productId: string; fileBase64: string; contentType: string }) =>
    z
      .object({
        productId: z.string().uuid(),
        fileBase64: z.string().min(1),
        contentType: z.string(),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const { supabase } = context;
    const { enforceRateLimit, HOUR } = await import("@/lib/server/rate-limit");
    await enforceRateLimit(
      `photo:upload:${context.userId}`,
      60,
      HOUR,
      "Foram carregadas muitas fotos na última hora. Tente mais tarde.",
    );
    if (!ALLOWED.includes(data.contentType))
      throw new Error("Tipo de ficheiro não suportado (use PNG, JPEG ou WebP)");
    const bytes = Buffer.from(data.fileBase64, "base64");
    if (bytes.length > 5 * 1024 * 1024) throw new Error("Foto demasiado grande (máx. 5 MB)");

    const { data: product, error: pErr } = await supabase
      .from("products")
      .select("id, photo_path")
      .eq("id", data.productId)
      .single();
    if (pErr || !product) throw new Error("Produto não encontrado");

    const ext = data.contentType.split("/")[1];
    const path = `${data.productId}/${crypto.randomUUID()}.${ext}`;
    const { error: upErr } = await supabase.storage
      .from("product-photos")
      .upload(path, bytes, { contentType: data.contentType, upsert: false });
    if (upErr) throw new Error(`Erro ao carregar a foto: ${upErr.message}`);

    const { error } = await supabase
      .from("products")
      .update({ photo_path: path })
      .eq("id", data.productId);
    if (error) throw error;

    if (product.photo_path)
      await supabase.storage.from("product-photos").remove([product.photo_path]);
    return { ok: true as const, path };
  });

/** Remove a foto de um produto. */
export const removeProductPhoto = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { productId: string }) =>
    z.object({ productId: z.string().uuid() }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const { supabase } = context;
    const { data: product } = await supabase
      .from("products")
      .select("photo_path")
      .eq("id", data.productId)
      .single();
    if (product?.photo_path)
      await supabase.storage.from("product-photos").remove([product.photo_path]);
    const { error } = await supabase
      .from("products")
      .update({ photo_path: null })
      .eq("id", data.productId);
    if (error) throw error;
    return { ok: true as const };
  });

/** URL temporário (1 h) para mostrar a foto de um produto. */
export const getProductPhotoUrl = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { path: string }) =>
    z.object({ path: z.string().min(1).max(300) }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const { data: signed, error } = await context.supabase.storage
      .from("product-photos")
      .createSignedUrl(data.path, 3600);
    if (error || !signed) throw new Error("Não foi possível obter a foto");
    return { url: signed.signedUrl };
  });
