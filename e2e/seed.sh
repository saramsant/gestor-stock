#!/bin/sh
# Recria a base LOCAL com as migrações e põe os dados dos testes E2E.
cd "$(dirname "$0")/.." || exit 1
. e2e/local-env.sh || exit 1
npx -y supabase@2 db reset --no-seed >/dev/null 2>&1 || { echo "db reset falhou"; exit 1; }
DB=$(docker ps --format '{{.Names}}' | grep '^supabase_db_' | head -1)
# Produtos e fornecedores de demonstração (as bases reais começam sem eles)
docker exec -i "$DB" psql -U postgres -q -v ON_ERROR_STOP=1 < supabase/tests/helpers/demo-data.psql || exit 1
docker exec -i "$DB" psql -U postgres -q -v ON_ERROR_STOP=1 <<'SQL'
UPDATE public.staff SET pin_hash = extensions.crypt('135790', extensions.gen_salt('bf')), must_change_pin = false WHERE name = 'Administrador';
-- App autenticadora do Administrador já associada (segredo fixo, ver TOTP_SECRET_HEX em lib.mjs)
INSERT INTO public.staff_totp (staff_id, secret, confirmed_at) VALUES ('00000000-0000-0000-0000-000000000001', decode('3132333435363738393031323334353637383930', 'hex'), now());
INSERT INTO public.staff (id, name, pin_hash, must_change_pin) VALUES
 ('00000000-0000-0000-0000-000000000002', 'Ana Auxiliar', extensions.crypt('246802', extensions.gen_salt('bf')), false),
 ('00000000-0000-0000-0000-000000000003', 'Carlos Cozinha', extensions.crypt('369258', extensions.gen_salt('bf')), false);
INSERT INTO public.user_roles (staff_id, role) VALUES ('00000000-0000-0000-0000-000000000002', 'auxiliar'), ('00000000-0000-0000-0000-000000000003', 'cozinha');
INSERT INTO public.residents (id, name, room) VALUES ('eeeeeeee-0000-0000-0000-000000000001', 'Maria Silva', '12');
SELECT set_config('app.stock_write', 'on', false) \g /dev/null
INSERT INTO public.stock_movements (product_id, warehouse_id, type, quantity, input_quantity, input_unit, staff_id, unit_price)
SELECT id, warehouse_id, 'entrada', 100, 100, stock_unit, '00000000-0000-0000-0000-000000000001',
       CASE name WHEN 'Creme Barreira 200 ml' THEN 3.20 WHEN 'Arroz Carolino' THEN 1.10 ELSE 6.50 END
  FROM public.products WHERE name IN ('Creme Barreira 200 ml', 'Arroz Carolino', 'Azeite Virgem Extra');
SQL
echo "base local pronta"
