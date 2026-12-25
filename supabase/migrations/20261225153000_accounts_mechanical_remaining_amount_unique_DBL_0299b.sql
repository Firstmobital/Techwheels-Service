-- DBL-0299b — Drop legacy 2-arg accounts_mechanical_remaining_amount overload.
-- CREATE OR REPLACE with extra defaulted params left both (numeric,numeric) and (numeric,numeric,numeric,numeric),
-- so 2-arg calls failed with "function ... is not unique" on Accounts desk list RPCs.

DROP FUNCTION IF EXISTS public.accounts_mechanical_remaining_amount(numeric, numeric);

CREATE OR REPLACE FUNCTION public.accounts_mechanical_remaining_amount(
  p_billed numeric,
  p_received numeric,
  p_round_off numeric DEFAULT 0,
  p_discount numeric DEFAULT 0
)
RETURNS numeric
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN p_billed IS NULL THEN NULL
    ELSE GREATEST(0, round(
      p_billed
      - COALESCE(p_received, 0)
      - COALESCE(p_round_off, 0)
      - COALESCE(p_discount, 0), 2))
  END;
$$;

COMMENT ON FUNCTION public.accounts_mechanical_remaining_amount(numeric, numeric, numeric, numeric) IS
  'DBL-0299: customer owed after receipts, round-off and customer discount (single overload; 2-arg legacy dropped).';

REVOKE ALL ON FUNCTION public.accounts_mechanical_remaining_amount(numeric, numeric, numeric, numeric) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.accounts_mechanical_remaining_amount(numeric, numeric, numeric, numeric) TO authenticated, service_role;