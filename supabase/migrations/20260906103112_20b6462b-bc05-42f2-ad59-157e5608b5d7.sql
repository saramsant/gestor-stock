-- Equipamentos com controlo de temperatura
CREATE TABLE public.equipment (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  location text,
  min_temp numeric NOT NULL DEFAULT 0,
  max_temp numeric NOT NULL DEFAULT 5,
  active boolean NOT NULL DEFAULT true,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.equipment TO authenticated;
GRANT ALL ON public.equipment TO service_role;
ALTER TABLE public.equipment ENABLE ROW LEVEL SECURITY;
CREATE POLICY equipment_select ON public.equipment FOR SELECT TO authenticated USING (true);
CREATE POLICY equipment_admin ON public.equipment FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'responsavel')) WITH CHECK (public.has_role(auth.uid(), 'responsavel'));

INSERT INTO public.equipment (name, location, min_temp, max_temp, sort_order) VALUES
  ('Frigorífico cozinha', 'Cozinha', 0, 5, 1),
  ('Câmara de frio', 'Cozinha', 0, 5, 2),
  ('Arca congeladora', 'Despensa', -25, -18, 3),
  ('Frigorífico copa', 'Copa', 0, 5, 4);

-- Registos de temperatura
CREATE TABLE public.equipment_temperatures (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  equipment_id uuid NOT NULL REFERENCES public.equipment(id) ON DELETE CASCADE,
  staff_id uuid NOT NULL REFERENCES public.staff(id),
  temperature numeric NOT NULL,
  in_range boolean NOT NULL DEFAULT true,
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX equipment_temperatures_created_idx ON public.equipment_temperatures (created_at DESC);
GRANT SELECT, INSERT, DELETE ON public.equipment_temperatures TO authenticated;
GRANT ALL ON public.equipment_temperatures TO service_role;
ALTER TABLE public.equipment_temperatures ENABLE ROW LEVEL SECURITY;
CREATE POLICY temps_select ON public.equipment_temperatures FOR SELECT TO authenticated USING (true);
CREATE POLICY temps_insert ON public.equipment_temperatures FOR INSERT TO authenticated WITH CHECK (staff_id = public.current_staff_id());
CREATE POLICY temps_delete ON public.equipment_temperatures FOR DELETE TO authenticated USING (public.has_role(auth.uid(), 'responsavel'));

-- Tarefas de limpeza
CREATE TABLE public.cleaning_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  zone_id uuid REFERENCES public.zones(id) ON DELETE SET NULL,
  name text NOT NULL,
  frequency text NOT NULL DEFAULT 'diaria',
  active boolean NOT NULL DEFAULT true,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.cleaning_tasks TO authenticated;
GRANT ALL ON public.cleaning_tasks TO service_role;
ALTER TABLE public.cleaning_tasks ENABLE ROW LEVEL SECURITY;
CREATE POLICY cleaning_tasks_select ON public.cleaning_tasks FOR SELECT TO authenticated USING (true);
CREATE POLICY cleaning_tasks_admin ON public.cleaning_tasks FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'responsavel')) WITH CHECK (public.has_role(auth.uid(), 'responsavel'));

INSERT INTO public.cleaning_tasks (name, frequency, sort_order) VALUES
  ('Limpar e desinfetar superfícies', 'diaria', 1),
  ('Lavar o chão', 'diaria', 2),
  ('Despejar e higienizar caixotes do lixo', 'diaria', 3),
  ('Limpar casas de banho / sanitários', 'diaria', 4),
  ('Limpar puxadores e corrimãos', 'diaria', 5),
  ('Limpar vidros e janelas', 'semanal', 6),
  ('Desinfeção profunda', 'mensal', 7);

-- Registos de limpeza
CREATE TABLE public.cleaning_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id uuid NOT NULL REFERENCES public.cleaning_tasks(id) ON DELETE CASCADE,
  zone_id uuid REFERENCES public.zones(id) ON DELETE SET NULL,
  staff_id uuid NOT NULL REFERENCES public.staff(id),
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX cleaning_logs_created_idx ON public.cleaning_logs (created_at DESC);
GRANT SELECT, INSERT, DELETE ON public.cleaning_logs TO authenticated;
GRANT ALL ON public.cleaning_logs TO service_role;
ALTER TABLE public.cleaning_logs ENABLE ROW LEVEL SECURITY;
CREATE POLICY cleaning_logs_select ON public.cleaning_logs FOR SELECT TO authenticated USING (true);
CREATE POLICY cleaning_logs_insert ON public.cleaning_logs FOR INSERT TO authenticated WITH CHECK (staff_id = public.current_staff_id());
CREATE POLICY cleaning_logs_delete ON public.cleaning_logs FOR DELETE TO authenticated USING (public.has_role(auth.uid(), 'responsavel'));

-- Não conformidades: ligação a equipamento e registo por qualquer funcionário em seu nome
ALTER TABLE public.haccp_non_conformities ADD COLUMN equipment_id uuid REFERENCES public.equipment(id) ON DELETE SET NULL;
DROP POLICY IF EXISTS haccp_nc_insert ON public.haccp_non_conformities;
CREATE POLICY haccp_nc_insert ON public.haccp_non_conformities FOR INSERT TO authenticated
  WITH CHECK (staff_id = public.current_staff_id());