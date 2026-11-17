-- =====================================================================
-- Buckets de armazenamento (privados). Antes eram criados à mão no
-- Lovable Cloud; num projeto Supabase novo têm de existir à partida.
-- As políticas de acesso já estão nas migrações anteriores.
-- =====================================================================
INSERT INTO storage.buckets (id, name, public) VALUES ('invoices', 'invoices', false)
ON CONFLICT (id) DO NOTHING;
INSERT INTO storage.buckets (id, name, public) VALUES ('product-photos', 'product-photos', false)
ON CONFLICT (id) DO NOTHING;
