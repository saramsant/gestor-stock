-- =====================================================================
-- Entrada com número de funcionário + código; código provisório visível
-- ao responsável enquanto não for usado.
--
--  - staff.employee_number: número atribuído automaticamente (1, 2, 3…);
--    o Administrador fica com o 1. Entra-se com o número e o PIN.
--  - verify_login(número, PIN): só a chave de serviço.
--  - staff.provisional_code_enc: o código provisório cifrado pelo servidor
--    (AES-GCM, chave fora da base de dados). O browser não lê esta coluna.
--    Apaga-se sozinho quando o PIN muda ou quando a pessoa escolhe o seu PIN:
--    o PIN pessoal nunca fica guardado de forma legível.
-- =====================================================================

CREATE SEQUENCE IF NOT EXISTS public.staff_employee_number_seq;
ALTER TABLE public.staff ADD COLUMN IF NOT EXISTS employee_number integer;

-- Números para quem já existe: Administrador primeiro, depois por antiguidade.
WITH ordered AS (
  SELECT id, row_number() OVER (
           ORDER BY (id = '00000000-0000-0000-0000-000000000001') DESC, created_at, name) AS n
    FROM public.staff
   WHERE employee_number IS NULL
)
UPDATE public.staff s SET employee_number = o.n
  FROM ordered o
 WHERE s.id = o.id;

SELECT setval('public.staff_employee_number_seq',
              GREATEST((SELECT COALESCE(max(employee_number), 0) FROM public.staff), 1),
              (SELECT count(*) > 0 FROM public.staff));
ALTER SEQUENCE public.staff_employee_number_seq OWNED BY public.staff.employee_number;
ALTER TABLE public.staff ALTER COLUMN employee_number SET DEFAULT nextval('public.staff_employee_number_seq');
ALTER TABLE public.staff ALTER COLUMN employee_number SET NOT NULL;
ALTER TABLE public.staff DROP CONSTRAINT IF EXISTS staff_employee_number_key;
ALTER TABLE public.staff ADD CONSTRAINT staff_employee_number_key UNIQUE (employee_number);
ALTER TABLE public.staff DROP CONSTRAINT IF EXISTS staff_employee_number_check;
ALTER TABLE public.staff ADD CONSTRAINT staff_employee_number_check CHECK (employee_number BETWEEN 1 AND 99999);

-- O número nunca muda (é o que a pessoa usa para entrar).
CREATE OR REPLACE FUNCTION public.staff_employee_number_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.employee_number IS DISTINCT FROM OLD.employee_number THEN
    RAISE EXCEPTION 'O número de funcionário não pode ser alterado';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS staff_employee_number_guard ON public.staff;
CREATE TRIGGER staff_employee_number_guard BEFORE UPDATE OF employee_number ON public.staff
  FOR EACH ROW EXECUTE FUNCTION public.staff_employee_number_guard();

-- O browser lê o número (lista de funcionários, a própria ficha).
GRANT SELECT (employee_number) ON public.staff TO authenticated;

-- ---------------------------------------------------------------------
-- Código provisório cifrado
-- ---------------------------------------------------------------------
ALTER TABLE public.staff ADD COLUMN IF NOT EXISTS provisional_code_enc text;
REVOKE SELECT (provisional_code_enc) ON public.staff FROM authenticated, anon;

/** Apaga o código guardado quando o PIN muda ou deixa de ser provisório. */
CREATE OR REPLACE FUNCTION public.staff_provisional_code_clear()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.pin_hash IS DISTINCT FROM OLD.pin_hash OR NOT NEW.must_change_pin OR NOT NEW.active THEN
    NEW.provisional_code_enc := NULL;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS staff_provisional_code_clear ON public.staff;
CREATE TRIGGER staff_provisional_code_clear BEFORE UPDATE ON public.staff
  FOR EACH ROW EXECUTE FUNCTION public.staff_provisional_code_clear();

/** Guarda o código cifrado, só se continuar provisório e por usar (chave de serviço). */
CREATE OR REPLACE FUNCTION public.store_provisional_code(_staff_id uuid, _enc text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE public.staff SET provisional_code_enc = _enc
   WHERE id = _staff_id AND must_change_pin AND active;
END $$;
REVOKE ALL ON FUNCTION public.store_provisional_code(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.store_provisional_code(uuid, text) TO service_role;

-- ---------------------------------------------------------------------
-- Entrada: número + PIN
-- ---------------------------------------------------------------------
/** Devolve o id do funcionário se o número e o PIN corresponderem (só a chave de serviço). */
CREATE OR REPLACE FUNCTION public.verify_login(_number integer, _pin text)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, extensions AS $$
  SELECT id FROM public.staff
   WHERE employee_number = _number
     AND _pin ~ '^\d{6}$'
     AND pin_hash = extensions.crypt(_pin, pin_hash)
$$;
REVOKE ALL ON FUNCTION public.verify_login(integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_login(integer, text) TO service_role;
