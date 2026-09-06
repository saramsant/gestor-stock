CREATE POLICY "Funcionários veem fotos de produtos" ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'product-photos');
CREATE POLICY "Responsável carrega fotos de produtos" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'product-photos' AND public.has_role(auth.uid(), 'responsavel'));
CREATE POLICY "Responsável atualiza fotos de produtos" ON storage.objects FOR UPDATE TO authenticated
  USING (bucket_id = 'product-photos' AND public.has_role(auth.uid(), 'responsavel'))
  WITH CHECK (bucket_id = 'product-photos' AND public.has_role(auth.uid(), 'responsavel'));
CREATE POLICY "Responsável apaga fotos de produtos" ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'product-photos' AND public.has_role(auth.uid(), 'responsavel'));