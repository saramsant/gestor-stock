CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

CREATE TYPE public.app_role AS ENUM ('auxiliar', 'cozinha', 'responsavel');
CREATE TYPE public.movement_type AS ENUM ('entrada', 'saida', 'ajuste');

-- Warehouses
CREATE TABLE public.warehouses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE,
  name text NOT NULL,
  color text NOT NULL DEFAULT 'olive',
  sort_order int NOT NULL DEFAULT 0
);
GRANT SELECT ON public.warehouses TO authenticated;
GRANT ALL ON public.warehouses TO service_role;
ALTER TABLE public.warehouses ENABLE ROW LEVEL SECURITY;

-- Categories
CREATE TABLE public.categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  warehouse_id uuid NOT NULL REFERENCES public.warehouses(id) ON DELETE CASCADE,
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.categories TO authenticated;
GRANT ALL ON public.categories TO service_role;
ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;

-- Products
CREATE TABLE public.products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  warehouse_id uuid NOT NULL REFERENCES public.warehouses(id),
  category_id uuid REFERENCES public.categories(id) ON DELETE SET NULL,
  name text NOT NULL,
  purchase_unit text NOT NULL DEFAULT 'caixa',
  stock_unit text NOT NULL DEFAULT 'unidade',
  consumption_unit text NOT NULL DEFAULT 'unidade',
  purchase_to_stock numeric(12,4) NOT NULL DEFAULT 1 CHECK (purchase_to_stock > 0),
  stock_to_consumption numeric(12,4) NOT NULL DEFAULT 1 CHECK (stock_to_consumption > 0),
  min_stock numeric(12,3) NOT NULL DEFAULT 0,
  requires_lot boolean NOT NULL DEFAULT false,
  requires_expiry boolean NOT NULL DEFAULT false,
  refrigerated boolean NOT NULL DEFAULT false,
  last_price numeric(12,4),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.products TO authenticated;
GRANT ALL ON public.products TO service_role;
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;

-- Suppliers
CREATE TABLE public.suppliers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  nif text,
  phone text,
  email text,
  notes text,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.suppliers TO authenticated;
GRANT ALL ON public.suppliers TO service_role;
ALTER TABLE public.suppliers ENABLE ROW LEVEL SECURITY;

-- Residents
CREATE TABLE public.residents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  room text,
  wing text,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.residents TO authenticated;
GRANT ALL ON public.residents TO service_role;
ALTER TABLE public.residents ENABLE ROW LEVEL SECURITY;

-- Zones
CREATE TABLE public.zones (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.zones TO authenticated;
GRANT ALL ON public.zones TO service_role;
ALTER TABLE public.zones ENABLE ROW LEVEL SECURITY;

-- Staff
CREATE TABLE public.staff (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  auth_user_id uuid UNIQUE,
  name text NOT NULL,
  pin_hash text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  must_change_pin boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT ON public.staff TO authenticated;
GRANT ALL ON public.staff TO service_role;
ALTER TABLE public.staff ENABLE ROW LEVEL SECURITY;

-- Roles (separate table)
CREATE TABLE public.user_roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  staff_id uuid NOT NULL REFERENCES public.staff(id) ON DELETE CASCADE,
  role public.app_role NOT NULL,
  UNIQUE (staff_id, role)
);
GRANT SELECT ON public.user_roles TO authenticated;
GRANT ALL ON public.user_roles TO service_role;
ALTER TABLE public.user_roles ENABLE ROW LEVEL SECURITY;

-- Movements
CREATE TABLE public.stock_movements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id uuid NOT NULL REFERENCES public.products(id),
  warehouse_id uuid NOT NULL REFERENCES public.warehouses(id),
  type public.movement_type NOT NULL,
  quantity numeric(14,4) NOT NULL,
  input_quantity numeric(14,4) NOT NULL,
  input_unit text NOT NULL,
  staff_id uuid NOT NULL REFERENCES public.staff(id),
  resident_id uuid REFERENCES public.residents(id),
  zone_id uuid REFERENCES public.zones(id),
  supplier_id uuid REFERENCES public.suppliers(id),
  batch_id uuid,
  unit_price numeric(12,4),
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX stock_movements_product_idx ON public.stock_movements(product_id);
CREATE INDEX stock_movements_created_idx ON public.stock_movements(created_at DESC);
CREATE INDEX stock_movements_resident_idx ON public.stock_movements(resident_id);
GRANT SELECT, INSERT ON public.stock_movements TO authenticated;
GRANT ALL ON public.stock_movements TO service_role;
ALTER TABLE public.stock_movements ENABLE ROW LEVEL SECURITY;

-- Access logs
CREATE TABLE public.access_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  staff_id uuid REFERENCES public.staff(id),
  action text NOT NULL,
  details jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT ON public.access_logs TO authenticated;
GRANT ALL ON public.access_logs TO service_role;
ALTER TABLE public.access_logs ENABLE ROW LEVEL SECURITY;

-- Login attempts (server only)
CREATE TABLE public.login_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ip text NOT NULL,
  success boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX login_attempts_ip_idx ON public.login_attempts(ip, created_at DESC);
GRANT ALL ON public.login_attempts TO service_role;
ALTER TABLE public.login_attempts ENABLE ROW LEVEL SECURITY;

-- Helper functions
CREATE OR REPLACE FUNCTION public.current_staff_id()
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT id FROM public.staff WHERE auth_user_id = auth.uid() AND active = true LIMIT 1
$$;

CREATE OR REPLACE FUNCTION public.has_role(_user_id uuid, _role public.app_role)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_roles ur
    JOIN public.staff s ON s.id = ur.staff_id
    WHERE s.auth_user_id = _user_id AND s.active = true AND ur.role = _role
  )
$$;

CREATE OR REPLACE FUNCTION public.can_access_warehouse(_user_id uuid, _warehouse_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT public.has_role(_user_id, 'responsavel')
    OR EXISTS (
      SELECT 1 FROM public.warehouses w
      WHERE w.id = _warehouse_id AND (
        (w.code = 'alimentar' AND public.has_role(_user_id, 'cozinha'))
        OR (w.code IN ('higiene','limpeza') AND public.has_role(_user_id, 'auxiliar'))
      )
    )
$$;

-- PIN verification: only service role may call
CREATE OR REPLACE FUNCTION public.verify_pin(_pin text)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, extensions AS $$
  SELECT id FROM public.staff
  WHERE active = true AND pin_hash = extensions.crypt(_pin, pin_hash)
  LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.verify_pin(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_pin(text) TO service_role;

CREATE OR REPLACE FUNCTION public.hash_pin(_pin text)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, extensions AS $$
  SELECT extensions.crypt(_pin, extensions.gen_salt('bf'))
$$;
REVOKE ALL ON FUNCTION public.hash_pin(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hash_pin(text) TO service_role;

-- Is a PIN already in use (for uniqueness), service role only
CREATE OR REPLACE FUNCTION public.pin_in_use(_pin text, _exclude_staff uuid DEFAULT NULL)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, extensions AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.staff
    WHERE pin_hash = extensions.crypt(_pin, pin_hash)
      AND (_exclude_staff IS NULL OR id <> _exclude_staff)
  )
$$;
REVOKE ALL ON FUNCTION public.pin_in_use(text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pin_in_use(text, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.update_updated_at_column()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = public AS $$
BEGIN NEW.updated_at = now(); RETURN NEW; END; $$;
CREATE TRIGGER update_products_updated_at BEFORE UPDATE ON public.products
FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- Stock view
CREATE OR REPLACE VIEW public.product_stock WITH (security_invoker = true) AS
  SELECT p.id AS product_id, COALESCE(SUM(m.quantity), 0)::numeric(14,4) AS stock
  FROM public.products p
  LEFT JOIN public.stock_movements m ON m.product_id = p.id
  GROUP BY p.id;
GRANT SELECT ON public.product_stock TO authenticated;
GRANT SELECT ON public.product_stock TO service_role;

-- Policies
CREATE POLICY "warehouses_select" ON public.warehouses FOR SELECT TO authenticated USING (true);

CREATE POLICY "categories_select" ON public.categories FOR SELECT TO authenticated USING (true);
CREATE POLICY "categories_admin" ON public.categories FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'responsavel')) WITH CHECK (public.has_role(auth.uid(), 'responsavel'));

CREATE POLICY "products_select" ON public.products FOR SELECT TO authenticated
  USING (public.can_access_warehouse(auth.uid(), warehouse_id));
CREATE POLICY "products_admin" ON public.products FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'responsavel')) WITH CHECK (public.has_role(auth.uid(), 'responsavel'));

CREATE POLICY "suppliers_admin" ON public.suppliers FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'responsavel')) WITH CHECK (public.has_role(auth.uid(), 'responsavel'));

CREATE POLICY "residents_select" ON public.residents FOR SELECT TO authenticated USING (true);
CREATE POLICY "residents_admin" ON public.residents FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'responsavel')) WITH CHECK (public.has_role(auth.uid(), 'responsavel'));

CREATE POLICY "zones_select" ON public.zones FOR SELECT TO authenticated USING (true);
CREATE POLICY "zones_admin" ON public.zones FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'responsavel')) WITH CHECK (public.has_role(auth.uid(), 'responsavel'));

CREATE POLICY "staff_select" ON public.staff FOR SELECT TO authenticated
  USING (auth_user_id = auth.uid() OR public.has_role(auth.uid(), 'responsavel'));

CREATE POLICY "user_roles_select" ON public.user_roles FOR SELECT TO authenticated
  USING (staff_id = public.current_staff_id() OR public.has_role(auth.uid(), 'responsavel'));

CREATE POLICY "movements_select" ON public.stock_movements FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'responsavel') OR staff_id = public.current_staff_id());
CREATE POLICY "movements_insert_exit" ON public.stock_movements FOR INSERT TO authenticated
  WITH CHECK (
    staff_id = public.current_staff_id()
    AND public.can_access_warehouse(auth.uid(), warehouse_id)
    AND (type = 'saida' OR public.has_role(auth.uid(), 'responsavel'))
  );

CREATE POLICY "access_logs_insert" ON public.access_logs FOR INSERT TO authenticated
  WITH CHECK (staff_id = public.current_staff_id());
CREATE POLICY "access_logs_select" ON public.access_logs FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'responsavel'));

-- Seed data
INSERT INTO public.warehouses (code, name, color, sort_order) VALUES
  ('alimentar', 'Alimentar', 'olive', 1),
  ('higiene', 'Higiene e Consumíveis', 'terracotta', 2),
  ('limpeza', 'Limpeza', 'sky', 3);

INSERT INTO public.categories (warehouse_id, name)
SELECT w.id, c.name FROM public.warehouses w
JOIN (VALUES
  ('alimentar','Mercearia'),('alimentar','Laticínios'),('alimentar','Carne e Peixe'),('alimentar','Frutas e Legumes'),('alimentar','Bebidas'),
  ('higiene','Fraldas'),('higiene','Cremes e Higiene Corporal'),('higiene','Luvas e Descartáveis'),
  ('limpeza','Detergentes'),('limpeza','Desinfetantes'),('limpeza','Papel e Sacos')
) AS c(code, name) ON c.code = w.code;

INSERT INTO public.zones (name) VALUES
  ('Refeitório'),('Cozinha'),('Sala de Estar'),('Piso 0 - Quartos'),('Piso 1 - Quartos'),('Casas de Banho Comuns'),('Lavandaria'),('Receção');

INSERT INTO public.products (warehouse_id, category_id, name, purchase_unit, stock_unit, consumption_unit, purchase_to_stock, stock_to_consumption, min_stock, requires_lot, requires_expiry, refrigerated, last_price)
SELECT w.id, c.id, p.name, p.pu, p.su, p.cu, p.pts, p.stc, p.min, p.lot, p.exp, p.refr, p.price
FROM (VALUES
  ('alimentar','Mercearia','Arroz Carolino','saco 5 kg','kg','kg',5,1,20,true,true,false,1.10),
  ('alimentar','Mercearia','Massa Esparguete','caixa 12 pacotes','pacote 500 g','pacote 500 g',12,1,24,true,true,false,0.85),
  ('alimentar','Mercearia','Azeite Virgem Extra','caixa 6 garrafas','garrafa 1 L','garrafa 1 L',6,1,6,true,true,false,6.50),
  ('alimentar','Laticínios','Leite Meio-Gordo UHT','palete 6 pacotes','pacote 1 L','pacote 1 L',6,1,48,true,true,false,0.79),
  ('alimentar','Laticínios','Iogurte Natural','caixa 24 unidades','unidade','unidade',24,1,48,true,true,true,0.32),
  ('alimentar','Carne e Peixe','Frango Inteiro Congelado','caixa 10 kg','kg','kg',10,1,20,true,true,true,2.90),
  ('alimentar','Bebidas','Água 1,5 L','pack 6 garrafas','garrafa','garrafa',6,1,60,false,true,false,0.25),
  ('higiene','Fraldas','Fralda Adulto Tamanho M','caixa 5000 unidades','pacote 10 unidades','fralda',500,10,50,false,false,false,0.45),
  ('higiene','Fraldas','Fralda Adulto Tamanho L','caixa 5000 unidades','pacote 10 unidades','fralda',500,10,50,false,false,false,0.48),
  ('higiene','Cremes e Higiene Corporal','Creme Barreira 200 ml','caixa 12 tubos','tubo','tubo',12,1,6,true,true,false,3.20),
  ('higiene','Cremes e Higiene Corporal','Toalhitas Húmidas','caixa 12 embalagens','embalagem 80 un','embalagem 80 un',12,1,12,false,true,false,1.40),
  ('higiene','Luvas e Descartáveis','Luvas Nitrilo M','caixa 10 embalagens','embalagem 100 un','embalagem 100 un',10,1,10,true,true,false,5.90),
  ('limpeza','Detergentes','Detergente Multiusos 5 L','fardo 4 garrafões','garrafão 5 L','garrafão 5 L',4,1,4,false,false,false,7.80),
  ('limpeza','Desinfetantes','Lixívia 5 L','fardo 4 garrafões','garrafão 5 L','garrafão 5 L',4,1,4,false,false,false,2.10),
  ('limpeza','Papel e Sacos','Papel Higiénico Industrial','fardo 6 rolos','rolo','rolo',6,1,24,false,false,false,1.35)
) AS p(wcode, cname, name, pu, su, cu, pts, stc, min, lot, exp, refr, price)
JOIN public.warehouses w ON w.code = p.wcode
JOIN public.categories c ON c.warehouse_id = w.id AND c.name = p.cname;

INSERT INTO public.suppliers (name, nif) VALUES
  ('Makro Portugal', '500000000'),
  ('Distribuidora Alimentar Local', NULL),
  ('Higiene & Cuidados Lda', NULL);

-- Initial administrator (PIN 1234, must change on first login)
INSERT INTO public.staff (id, name, pin_hash, must_change_pin)
VALUES ('00000000-0000-0000-0000-000000000001', 'Administrador', extensions.crypt('1234', extensions.gen_salt('bf')), true);
INSERT INTO public.user_roles (staff_id, role) VALUES ('00000000-0000-0000-0000-000000000001', 'responsavel');