-- =====================================================================
-- Fase R4 — Custo médio ponderado e relatórios corretos
-- (docs/PLANO-CORRECOES.md, decisão D5; problemas M1, M2, B11 de
--  docs/ANALISE_FUNCIONAL.md §10)
--
--  1) products.avg_cost: custo médio ponderado por unidade de stock
--  2) stock_movements.unit_cost: valor por unidade de cada movimento
--     (unit_price continua a ser o preço de compra das entradas)
--       entrada ............ preço de compra (sem preço: custo médio atual);
--                            custo médio = (stock × custo + qtd × preço) / (stock + qtd);
--                            com stock ≤ 0 ou sem custo, passa a ser o preço da entrada
--       saída .............. custo médio atual (não o altera)
--       estorno de entrada . preço da entrada estornada; retira-a do custo médio:
--                            (stock × custo − qtd × preço) / (stock − qtd), se o stock
--                            que fica for > 0 e o resultado não for negativo
--       outros ajustes ..... custo médio atual (não o altera)
--     Calculado num trigger, para todos os movimentos (todas as funções).
--  3) Reconstrução do histórico (rebuild_movement_costs): preenche unit_cost
--     de todos os movimentos antigos e o avg_cost de cada produto.
--  4) Campo calculado «reversed» para os relatórios ignorarem o que foi estornado
--  5) Temperaturas: a nota da leitura deixa de ser gravada como ação corretiva
-- =====================================================================

ALTER TABLE public.products ADD COLUMN IF NOT EXISTS avg_cost numeric(14,6);
ALTER TABLE public.stock_movements ADD COLUMN IF NOT EXISTS unit_cost numeric(14,6);

-- Os movimentos continuam imutáveis; a única exceção nova é a reconstrução
-- dos custos (marca app.cost_rebuild, ligada só por rebuild_movement_costs).
CREATE OR REPLACE FUNCTION public.forbid_movement_change()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  ignored text[] := ARRAY['accounting_export_id'];
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Os movimentos de stock não podem ser apagados; registe um movimento de correção.';
  END IF;
  IF current_setting('app.cost_rebuild', true) IS NOT DISTINCT FROM 'on' THEN
    ignored := ignored || 'unit_cost';
  END IF;
  IF (to_jsonb(NEW) - ignored) IS DISTINCT FROM (to_jsonb(OLD) - ignored) THEN
    RAISE EXCEPTION 'Os movimentos de stock não podem ser alterados; registe um movimento de correção.';
  END IF;
  RETURN NEW;
END $$;

-- ---------------------------------------------------------------------
-- Regra do custo médio (uma só implementação, usada pelo trigger e pela reconstrução).
-- Devolve o custo do movimento e o novo custo médio do produto.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.movement_cost(
  _type public.movement_type, _quantity numeric, _unit_price numeric, _reversed_price numeric,
  _is_reversal boolean, _stock numeric, _avg numeric,
  OUT unit_cost numeric, OUT new_avg numeric)
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  q numeric := abs(_quantity);
  candidate numeric;
BEGIN
  new_avg := _avg;
  IF _type = 'entrada' THEN
    unit_cost := COALESCE(_unit_price, _avg);
    IF _unit_price IS NOT NULL THEN
      IF _avg IS NULL OR _stock <= 0 THEN
        new_avg := _unit_price;
      ELSE
        new_avg := (_stock * _avg + q * _unit_price) / (_stock + q);
      END IF;
    END IF;
  ELSIF _type = 'ajuste' AND _is_reversal THEN
    unit_cost := COALESCE(_reversed_price, _avg);
    IF _reversed_price IS NOT NULL AND _avg IS NOT NULL AND _stock - q > 0 THEN
      candidate := (_stock * _avg - q * _reversed_price) / (_stock - q);
      IF candidate >= 0 THEN new_avg := candidate; END IF;
    END IF;
  ELSE
    unit_cost := _avg;  -- saídas e ajustes de inventário: ao custo médio, sem o alterar
  END IF;
  unit_cost := round(unit_cost, 6);
  new_avg := round(new_avg, 6);
END $$;

-- ---------------------------------------------------------------------
-- Trigger: valoriza cada movimento novo e atualiza o custo médio do produto
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.stock_movement_set_cost()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  cur_stock numeric;
  cur_avg numeric;
  rev_price numeric;
  r record;
BEGIN
  -- Mesmo trinco por produto que as saídas: o custo médio é calculado em série.
  PERFORM pg_advisory_xact_lock(hashtext(NEW.product_id::text));
  SELECT COALESCE(SUM(quantity), 0) INTO cur_stock FROM public.stock_movements WHERE product_id = NEW.product_id;
  SELECT avg_cost INTO cur_avg FROM public.products WHERE id = NEW.product_id FOR UPDATE;
  IF NEW.reverses_movement_id IS NOT NULL THEN
    SELECT unit_price INTO rev_price FROM public.stock_movements WHERE id = NEW.reverses_movement_id;
  END IF;

  r := public.movement_cost(NEW.type, NEW.quantity, NEW.unit_price, rev_price,
                            NEW.reverses_movement_id IS NOT NULL, cur_stock, cur_avg);
  NEW.unit_cost := r.unit_cost;
  IF r.new_avg IS DISTINCT FROM cur_avg THEN
    UPDATE public.products SET avg_cost = r.new_avg WHERE id = NEW.product_id;
  END IF;
  RETURN NEW;
END $$;
-- (Corre depois de stock_movement_insert_guard: os triggers BEFORE correm por ordem alfabética.)
DROP TRIGGER IF EXISTS stock_movement_set_cost ON public.stock_movements;
CREATE TRIGGER stock_movement_set_cost BEFORE INSERT ON public.stock_movements
  FOR EACH ROW EXECUTE FUNCTION public.stock_movement_set_cost();

-- ---------------------------------------------------------------------
-- 3) Reconstrução: percorre o histórico de cada produto por ordem cronológica
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.rebuild_movement_costs(_product_id uuid DEFAULT NULL)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  p record;
  m record;
  s numeric;
  a numeric;
  r record;
  n integer := 0;
BEGIN
  PERFORM set_config('app.cost_rebuild', 'on', true);
  FOR p IN SELECT id FROM public.products WHERE _product_id IS NULL OR id = _product_id ORDER BY id LOOP
    PERFORM pg_advisory_xact_lock(hashtext(p.id::text));
    s := 0;
    a := NULL;
    FOR m IN
      SELECT sm.id, sm.type, sm.quantity, sm.unit_price, sm.unit_cost, sm.reverses_movement_id, o.unit_price AS rev_price
        FROM public.stock_movements sm
        LEFT JOIN public.stock_movements o ON o.id = sm.reverses_movement_id
       WHERE sm.product_id = p.id
       ORDER BY sm.created_at, (sm.reverses_movement_id IS NOT NULL), sm.id
    LOOP
      r := public.movement_cost(m.type, m.quantity, m.unit_price, m.rev_price, m.reverses_movement_id IS NOT NULL, s, a);
      IF r.unit_cost IS DISTINCT FROM m.unit_cost THEN
        UPDATE public.stock_movements SET unit_cost = r.unit_cost WHERE id = m.id;
        n := n + 1;
      END IF;
      a := r.new_avg;
      s := s + m.quantity;
    END LOOP;
    UPDATE public.products SET avg_cost = a WHERE id = p.id AND avg_cost IS DISTINCT FROM a;
  END LOOP;
  PERFORM set_config('app.cost_rebuild', '', true);
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION public.rebuild_movement_costs(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rebuild_movement_costs(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.movement_cost(public.movement_type, numeric, numeric, numeric, boolean, numeric, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.movement_cost(public.movement_type, numeric, numeric, numeric, boolean, numeric, numeric) TO authenticated, service_role;

-- Preencher o histórico existente (os custos das saídas antigas estavam vazios).
SELECT public.rebuild_movement_costs();

-- ---------------------------------------------------------------------
-- 4) «reversed»: campo calculado do PostgREST (select=*,reversed)
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.reversed(public.stock_movements)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.stock_movements r WHERE r.reverses_movement_id = $1.id)
$$;
REVOKE ALL ON FUNCTION public.reversed(public.stock_movements) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reversed(public.stock_movements) TO authenticated, service_role;

-- ---------------------------------------------------------------------
-- 5) Temperaturas (versão da R2 + B11)
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.record_temperature(
  _equipment_id uuid, _temperature numeric, _note text DEFAULT NULL, _client_op_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE
  me uuid := public.current_staff_id();
  prev jsonb;
  eq record;
  in_range boolean;
BEGIN
  IF me IS NULL THEN RAISE EXCEPTION 'Sessão inválida' USING ERRCODE = '42501'; END IF;
  IF NOT (public.has_role(auth.uid(), 'cozinha') OR public.has_role(auth.uid(), 'responsavel')) THEN
    RAISE EXCEPTION 'Só a cozinha e os responsáveis registam temperaturas' USING ERRCODE = '42501';
  END IF;
  prev := public.client_op_begin(_client_op_id, me, 'temperature');
  IF prev IS NOT NULL THEN RETURN prev; END IF;

  SELECT id, name, min_temp, max_temp, active INTO eq FROM public.equipment WHERE id = _equipment_id;
  IF NOT FOUND OR NOT eq.active THEN RAISE EXCEPTION 'Equipamento não encontrado'; END IF;
  in_range := _temperature BETWEEN eq.min_temp AND eq.max_temp;

  INSERT INTO public.equipment_temperatures (equipment_id, staff_id, temperature, in_range, note)
  VALUES (eq.id, me, _temperature, in_range, NULLIF(trim(_note), ''));

  IF NOT in_range THEN
    -- B11: a nota da leitura fica na descrição; a ação corretiva só se regista ao resolver.
    INSERT INTO public.haccp_non_conformities (source, type, description, equipment_id, staff_id)
    VALUES ('temperatura', 'temperatura',
      format('%s: %s°C fora dos limites (%s°C a %s°C)', eq.name, trim_scale(_temperature),
             trim_scale(eq.min_temp), trim_scale(eq.max_temp))
        || COALESCE(' — Nota: ' || NULLIF(trim(_note), ''), ''),
      eq.id, me);
  END IF;

  RETURN public.client_op_finish(_client_op_id,
    jsonb_build_object('inRange', in_range, 'min', eq.min_temp, 'max', eq.max_temp));
END $$;
REVOKE ALL ON FUNCTION public.record_temperature(uuid, numeric, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_temperature(uuid, numeric, text, uuid) TO authenticated;
