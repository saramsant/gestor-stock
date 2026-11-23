-- =====================================================================
-- Leitura só para funcionários.
-- Várias políticas permitiam ler a qualquer utilizador autenticado
-- (USING true). Num projeto Supabase com registo público de contas
-- ativo, um estranho podia criar uma conta e ler utentes, faturas, HACCP…
-- Passam a exigir uma sessão de funcionário ativo (current_staff_id()).
-- (Desligar também o registo público: Authentication → Sign In / Providers
--  → «Allow new users to sign up» = off. Ver README.)
-- =====================================================================
DO $$
DECLARE pol record;
BEGIN
  FOR pol IN
    SELECT schemaname, tablename, policyname
      FROM pg_policies
     WHERE schemaname = 'public' AND cmd = 'SELECT' AND qual = 'true'
       AND 'authenticated' = ANY (roles)
  LOOP
    EXECUTE format('ALTER POLICY %I ON %I.%I USING (public.current_staff_id() IS NOT NULL)',
                   pol.policyname, pol.schemaname, pol.tablename);
  END LOOP;
END $$;

ALTER POLICY "Utilizadores autenticados lêem faturas" ON storage.objects
  USING (bucket_id = 'invoices' AND public.current_staff_id() IS NOT NULL);
ALTER POLICY "Funcionários veem fotos de produtos" ON storage.objects
  USING (bucket_id = 'product-photos' AND public.current_staff_id() IS NOT NULL);
