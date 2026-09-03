-- Storage RLS for invoices bucket
CREATE POLICY "Responsáveis fazem upload de faturas"
  ON storage.objects
  FOR INSERT
  TO authenticated
  WITH CHECK (bucket_id = 'invoices' AND public.has_role(auth.uid(), 'responsavel'::app_role));

CREATE POLICY "Utilizadores autenticados lêem faturas"
  ON storage.objects
  FOR SELECT
  TO authenticated
  USING (bucket_id = 'invoices');

CREATE POLICY "Responsáveis apagam faturas"
  ON storage.objects
  FOR DELETE
  TO authenticated
  USING (bucket_id = 'invoices' AND public.has_role(auth.uid(), 'responsavel'::app_role));