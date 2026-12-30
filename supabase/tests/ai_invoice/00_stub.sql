-- Local-only stand-ins (signatures from production, 30 Dec 2026). Invented cars and people.
\ir ../ev_estimate/00_stub.sql
ALTER TABLE public.ai_control_agent_registry ADD COLUMN IF NOT EXISTS archived boolean NOT NULL DEFAULT false, ADD COLUMN IF NOT EXISTS status text;
ALTER TABLE public.ai_os_tasks ADD COLUMN IF NOT EXISTS not_before timestamptz, ADD COLUMN IF NOT EXISTS created_at timestamptz DEFAULT now();
CREATE OR REPLACE FUNCTION public._bodyshop_ensure_settlement(p integer) RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE v bigint; BEGIN
  SELECT id INTO v FROM bodyshop_settlements WHERE repair_card_id = p;
  IF v IS NULL THEN INSERT INTO bodyshop_settlements (repair_card_id, job_card_no) SELECT id, job_card_no FROM bodyshop_repair_cards WHERE id = p RETURNING id INTO v; END IF;
  RETURN v; END $$;
CREATE OR REPLACE FUNCTION public.recalc_bodyshop_settlement(p bigint) RETURNS void LANGUAGE sql AS $$
  UPDATE bodyshop_repair_cards c SET billed_amount = s.invoice_amount FROM bodyshop_settlements s WHERE s.id = p AND c.id = s.repair_card_id $$;
CREATE OR REPLACE FUNCTION public.ai_os_wait_next(p_agent uuid, p_since timestamptz, p_checks integer) RETURNS timestamptz LANGUAGE sql AS $$
  SELECT CASE WHEN p_checks <= 3 THEN now() + make_interval(mins => 30 * p_checks) END $$;
CREATE TABLE IF NOT EXISTS public.ai_os_credentials (name text, secret_set boolean, agent_ids uuid[]);
INSERT INTO public.ai_os_credentials VALUES ('tata-ev-dms-parts', true, '{e7a0c0de-0372-4000-a000-000000000001}'), ('tata-ev-dms-manager', true, '{}');
