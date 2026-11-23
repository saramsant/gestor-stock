-- =====================================================================
-- Exportação para a contabilidade (decisão D6)
--  - Uma exportação junta as faturas CONFIRMADAS de um período que ainda
--    não foram enviadas, regista-as em accounting_exports e marca-as
--    (invoices.accounting_export_id). Depois de enviadas, as faturas não
--    podem ser anuladas nem alteradas (triggers da migração 20260906132937).
--  - O ficheiro (Excel) é gerado na app a partir destes dados e pode ser
--    descarregado de novo a qualquer momento.
--  - Inclui o resumo dos consumos do período ao custo médio ponderado
--    (saídas, quebras e sobras de inventário, entradas).
-- =====================================================================

-- Data contabilística: a da fatura; sem ela, o dia (em Lisboa) em que foi registada.
CREATE OR REPLACE FUNCTION public.invoice_accounting_date(public.invoices)
RETURNS date LANGUAGE sql STABLE AS $$
  SELECT COALESCE($1.invoice_date, ($1.created_at AT TIME ZONE 'Europe/Lisbon')::date)
$$;
GRANT EXECUTE ON FUNCTION public.invoice_accounting_date(public.invoices) TO authenticated, service_role;

CREATE INDEX IF NOT EXISTS invoices_status_export_idx ON public.invoices (status, accounting_export_id);

/** Resumo do período antes de exportar. */
CREATE OR REPLACE FUNCTION public.accounting_export_preview(_from date, _to date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = public AS $$
DECLARE r jsonb;
BEGIN
  IF public.current_staff_id() IS NULL OR NOT public.has_role(auth.uid(), 'responsavel') THEN
    RAISE EXCEPTION 'Sem permissão' USING ERRCODE = '42501';
  END IF;
  SELECT jsonb_build_object(
    'toExport', count(*) FILTER (WHERE i.status = 'confirmada' AND i.accounting_export_id IS NULL),
    'toExportTotal', COALESCE(sum(i.total_amount) FILTER (WHERE i.status = 'confirmada' AND i.accounting_export_id IS NULL), 0),
    'alreadyExported', count(*) FILTER (WHERE i.status = 'confirmada' AND i.accounting_export_id IS NOT NULL),
    'drafts', count(*) FILTER (WHERE i.status = 'rascunho'),
    'withoutTotal', count(*) FILTER (WHERE i.status = 'confirmada' AND i.accounting_export_id IS NULL AND i.total_amount IS NULL))
    INTO r
    FROM public.invoices i
   WHERE public.invoice_accounting_date(i) BETWEEN _from AND _to;
  RETURN r;
END $$;
REVOKE ALL ON FUNCTION public.accounting_export_preview(date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_export_preview(date, date) TO authenticated;

/**
 * Cria a exportação: faturas confirmadas do período ainda não enviadas.
 * Devolve o id. Numa só transação, com trinco (duas exportações em simultâneo não
 * levam a mesma fatura).
 */
CREATE OR REPLACE FUNCTION public.create_accounting_export(_from date, _to date, _note text DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE
  me uuid := public.current_staff_id();
  ids uuid[];
  n integer;
  total numeric;
  new_id uuid;
BEGIN
  IF me IS NULL OR NOT public.has_role(auth.uid(), 'responsavel') THEN
    RAISE EXCEPTION 'Sem permissão' USING ERRCODE = '42501';
  END IF;
  IF _from IS NULL OR _to IS NULL OR _from > _to THEN RAISE EXCEPTION 'Período inválido'; END IF;
  IF _to - _from > 366 THEN RAISE EXCEPTION 'O período não pode ter mais de um ano'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('accounting:export'));

  SELECT array_agg(i.id ORDER BY public.invoice_accounting_date(i), i.created_at), count(*), COALESCE(sum(i.total_amount), 0)
    INTO ids, n, total
    FROM public.invoices i
   WHERE i.status = 'confirmada' AND i.accounting_export_id IS NULL
     AND public.invoice_accounting_date(i) BETWEEN _from AND _to;
  IF COALESCE(n, 0) = 0 THEN
    RAISE EXCEPTION 'Não há faturas confirmadas por exportar neste período';
  END IF;
  PERFORM 1 FROM public.invoices WHERE id = ANY (ids) FOR UPDATE;

  INSERT INTO public.accounting_exports (exported_by_staff_id, period_from, period_to, row_count, total_amount, note)
  VALUES (me, _from, _to, n, total, NULLIF(trim(_note), ''))
  RETURNING id INTO new_id;

  UPDATE public.invoices SET accounting_export_id = new_id WHERE id = ANY (ids);

  INSERT INTO public.access_logs (staff_id, action, details)
  VALUES (me, 'accounting_export', jsonb_build_object('exportId', new_id, 'from', _from, 'to', _to, 'invoices', n, 'total', total));
  RETURN new_id;
END $$;
REVOKE ALL ON FUNCTION public.create_accounting_export(date, date, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_accounting_export(date, date, text) TO authenticated;

/**
 * Consumos do período ao custo médio ponderado (unit_cost), por armazém, categoria e tipo:
 *   entrada_fatura, entrada_manual, saida, quebra, sobra.
 * Ignora o que foi estornado (entradas de faturas anuladas) e os próprios estornos.
 */
CREATE OR REPLACE FUNCTION public.accounting_consumption(_from date, _to date)
RETURNS TABLE (warehouse text, category text, kind text, movements bigint, quantity_value numeric, without_cost bigint)
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = public AS $$
BEGIN
  IF public.current_staff_id() IS NULL OR NOT public.has_role(auth.uid(), 'responsavel') THEN
    RAISE EXCEPTION 'Sem permissão' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT w.name, COALESCE(c.name, 'Sem categoria'),
         CASE
           WHEN m.type = 'entrada' AND m.invoice_id IS NOT NULL THEN 'entrada_fatura'
           WHEN m.type = 'entrada' THEN 'entrada_manual'
           WHEN m.type = 'saida' THEN 'saida'
           WHEN m.quantity < 0 THEN 'quebra'
           ELSE 'sobra'
         END,
         count(*),
         round(COALESCE(sum(abs(m.quantity) * m.unit_cost), 0), 2),
         count(*) FILTER (WHERE m.unit_cost IS NULL)
    FROM public.stock_movements m
    JOIN public.products p ON p.id = m.product_id
    JOIN public.warehouses w ON w.id = m.warehouse_id
    LEFT JOIN public.categories c ON c.id = p.category_id
   WHERE m.created_at >= (_from::timestamp AT TIME ZONE 'Europe/Lisbon')
     AND m.created_at < ((_to + 1)::timestamp AT TIME ZONE 'Europe/Lisbon')
     AND m.reverses_movement_id IS NULL
     AND NOT EXISTS (SELECT 1 FROM public.stock_movements r WHERE r.reverses_movement_id = m.id)
   GROUP BY 1, 2, 3, w.sort_order
   ORDER BY w.sort_order, 2, 3;
END $$;
REVOKE ALL ON FUNCTION public.accounting_consumption(date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_consumption(date, date) TO authenticated;
