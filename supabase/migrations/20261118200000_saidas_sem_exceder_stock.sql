-- =====================================================================
-- Saídas não podem exceder o stock
-- Antes, uma saída acima do stock era aceite e assinalada (over_stock).
-- Passa a ser recusada; a coluna over_stock fica para o histórico.
-- =====================================================================
CREATE OR REPLACE FUNCTION public.register_exits(
  _items jsonb, _resident_id uuid DEFAULT NULL, _zone_id uuid DEFAULT NULL,
  _note text DEFAULT NULL, _client_op_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE
  me uuid := public.current_staff_id();
  prev jsonb;
  batch uuid := gen_random_uuid();
  it jsonb;
  p record;
  qty numeric;
  qty_stock numeric;
  current_stock numeric;
  n integer := 0;
  over integer := 0;
BEGIN
  IF me IS NULL THEN RAISE EXCEPTION 'Sessão inválida' USING ERRCODE = '42501'; END IF;
  IF jsonb_typeof(_items) <> 'array' OR jsonb_array_length(_items) = 0 THEN
    RAISE EXCEPTION 'Sem produtos para dar saída';
  END IF;

  prev := public.client_op_begin(_client_op_id, me, 'exit');
  IF prev IS NOT NULL THEN RETURN prev; END IF;

  FOR it IN SELECT * FROM jsonb_array_elements(_items) LOOP
    qty := (it->>'quantity')::numeric;
    IF qty IS NULL OR qty <= 0 THEN RAISE EXCEPTION 'Quantidade inválida'; END IF;

    SELECT pr.id, pr.name, pr.warehouse_id, pr.stock_to_consumption, pr.consumption_unit, pr.active, w.code AS wh_code
      INTO p
      FROM public.products pr JOIN public.warehouses w ON w.id = pr.warehouse_id
     WHERE pr.id = (it->>'productId')::uuid;
    IF NOT FOUND THEN RAISE EXCEPTION 'Produto não encontrado ou sem acesso'; END IF;
    IF NOT p.active THEN RAISE EXCEPTION 'O produto % está inativo', p.name; END IF;
    IF p.wh_code = 'higiene' AND _resident_id IS NULL THEN
      RAISE EXCEPTION 'As saídas de higiene têm de indicar o utente';
    END IF;

    -- Serializa saídas do mesmo produto: duas pessoas não gastam o mesmo stock.
    PERFORM pg_advisory_xact_lock(hashtext(p.id::text));
    qty_stock := qty / COALESCE(NULLIF(p.stock_to_consumption, 0), 1);
    current_stock := COALESCE(public.stock_of(p.id), 0);

    -- Não se dá saída de mais do que existe em stock (tolerância de arredondamento).
    IF qty_stock > current_stock + 0.0001 THEN
      RAISE EXCEPTION 'Stock insuficiente de %: há % % disponíveis.', p.name,
        trim_scale(round(GREATEST(current_stock, 0) * COALESCE(NULLIF(p.stock_to_consumption, 0), 1), 2)),
        p.consumption_unit
        USING ERRCODE = 'P0001', HINT = 'stock_insuficiente';
    END IF;

    INSERT INTO public.stock_movements
      (product_id, warehouse_id, type, quantity, input_quantity, input_unit, staff_id,
       resident_id, zone_id, batch_id, note, client_op_id, over_stock)
    VALUES
      (p.id, p.warehouse_id, 'saida', -qty_stock, qty, p.consumption_unit, me,
       _resident_id, _zone_id, batch, NULLIF(trim(_note), ''), _client_op_id, false);
    n := n + 1;
  END LOOP;

  RETURN public.client_op_finish(_client_op_id,
    jsonb_build_object('batchId', batch, 'count', n, 'overStock', over));
END $$;
