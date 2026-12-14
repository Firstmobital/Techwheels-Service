-- DBL-0221 — Settings: SA code → Branch map for DMS invoices.
--
-- The DMS invoice sheet (psf_revenue_dms) carries the dealer code's location (Sitapura / Ajmer Road), not
-- the physical branch. Shahpura and Tonk invoices arrive under the Sitapura dealer codes (3000840 / 500A840),
-- so the only way to tell them apart is the service advisor on the invoice (SA code, e.g. EHS1_500A840).
-- Owner request 14 Dec 2026: keep a list of every SA code with its branch in Settings, so downloaded DMS
-- invoices segregate by branch on their own and the cash book picks the branch from there.
--
--   dms_sa_code_branches              one row per SA code (upper-case) → branch
--   dms_sa_code_key(text)             canonical SA code key
--   dms_invoice_branch(...)           branch of one DMS row: mapped branch, else the sheet's location
--   dms_sa_code_branch_overview       Settings list: every SA code seen in DMS (or mapped) + branch + suggestion
--   dms_sa_code_branch_set            Settings: set / clear one SA code's branch
--   dms_sa_code_branch_bulk_set       Settings: set many at once (Excel import / apply suggestions)
--   cash_book_dms_rows                now segregates by dms_invoice_branch (latest sheet row per invoice first)
--   cash_book_dms_captures            new guard: one live capture per invoice across all branches
--
-- The SA code of a DMS row is employee_code, or sr_assigned_to when employee_code is empty (the sheet's
-- SR Assigned To column holds the same code).
-- Write access: admin, or modify on the 'employees' module (same as Employee Master in Settings).
--
-- Rollback: DROP the dms_sa_code_* functions, dms_invoice_branch, the trigger trg_cash_book_dms_captures_one_branch
-- and its function, the table dms_sa_code_branches; re-run cash_book_dms_rows from
-- 20261223100000_cash_book_dms_capture_DBL_0219.sql (DROP FUNCTION first: its return columns differ).

BEGIN;

-- ---------------------------------------------------------------------------
-- Key + table
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.dms_sa_code_key(p_code text)
RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$
  SELECT NULLIF(upper(regexp_replace(btrim(COALESCE(p_code, '')), '\s+', '', 'g')), '');
$$;

CREATE TABLE IF NOT EXISTS public.dms_sa_code_branches (
  sa_code     text PRIMARY KEY CHECK (sa_code = public.dms_sa_code_key(sa_code)),
  branch      text NOT NULL CHECK (length(btrim(branch)) > 0),
  note        text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  text,
  updated_by_uid uuid
);

COMMENT ON TABLE public.dms_sa_code_branches IS
  'DBL-0221: branch of each service-advisor code on the DMS invoice sheet. Used to segregate psf_revenue_dms invoices by branch (cash book DMS capture). Maintained in Settings → SA Code Branch Map.';

ALTER TABLE public.dms_sa_code_branches ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS dms_sa_code_branches_select ON public.dms_sa_code_branches;
CREATE POLICY dms_sa_code_branches_select ON public.dms_sa_code_branches
  FOR SELECT TO authenticated USING (true);
REVOKE ALL ON public.dms_sa_code_branches FROM anon, authenticated;
GRANT SELECT ON public.dms_sa_code_branches TO authenticated;

-- ---------------------------------------------------------------------------
-- Branch of one DMS row
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.dms_invoice_branch(
  p_employee_code text, p_sr_assigned_to text, p_location text, p_branch text
)
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT COALESCE(
    (SELECT m.branch FROM public.dms_sa_code_branches m
      WHERE m.sa_code = public.dms_sa_code_key(COALESCE(NULLIF(btrim(p_employee_code), ''), p_sr_assigned_to))),
    NULLIF(btrim(p_location), ''),
    NULLIF(btrim(p_branch), '')
  );
$$;

REVOKE ALL ON FUNCTION public.dms_invoice_branch(text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dms_invoice_branch(text, text, text, text) TO authenticated;

-- ---------------------------------------------------------------------------
-- Settings RPCs
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.dms_sa_code_branch_can_edit()
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT public.is_admin() OR public.has_module_modify('employees');
$$;

REVOKE ALL ON FUNCTION public.dms_sa_code_branch_can_edit() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dms_sa_code_branch_can_edit() TO authenticated;

-- Every SA code seen on the DMS sheet in the last p_days (or already mapped), with its branch.
-- suggested_branch: Employee Master location of that code, else the DMS sheet location.
CREATE OR REPLACE FUNCTION public.dms_sa_code_branch_overview(p_days integer DEFAULT 365)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_from date := current_date - GREATEST(1, LEAST(COALESCE(p_days, 365), 3650));
  v jsonb;
BEGIN
  IF NOT (public.is_admin() OR public.has_module_view('employees') OR public.has_module_modify('employees')) THEN
    RAISE EXCEPTION 'Insufficient permissions' USING ERRCODE = '42501';
  END IF;

  WITH d AS (
    SELECT public.dms_sa_code_key(COALESCE(NULLIF(btrim(x.employee_code), ''), x.sr_assigned_to)) AS sa_code,
           COALESCE(NULLIF(btrim(x.location), ''), x.branch) AS dms_location,
           x.portal,
           x.invoice_date
      FROM public.psf_revenue_dms x
     WHERE x.invoice_date >= v_from
  ), seen AS (
    SELECT sa_code,
           count(*) AS invoice_count,
           max(invoice_date) AS last_invoice_date,
           mode() WITHIN GROUP (ORDER BY dms_location) AS dms_location,
           mode() WITHIN GROUP (ORDER BY portal) AS portal
      FROM d WHERE sa_code IS NOT NULL
     GROUP BY sa_code
  ), em AS (
    SELECT DISTINCT ON (public.dms_sa_code_key(e.employee_code))
           public.dms_sa_code_key(e.employee_code) AS sa_code, e.employee_name, NULLIF(btrim(e.location), '') AS location
      FROM public.employee_master e
     WHERE public.dms_sa_code_key(e.employee_code) IS NOT NULL
     ORDER BY public.dms_sa_code_key(e.employee_code), e.is_active DESC NULLS LAST, e.updated_at DESC NULLS LAST
  ), codes AS (
    SELECT sa_code FROM seen UNION SELECT sa_code FROM public.dms_sa_code_branches
  )
  SELECT jsonb_build_object(
    'from', v_from,
    'can_edit', public.dms_sa_code_branch_can_edit(),
    'rows', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'sa_code', c.sa_code,
               'sa_name', em.employee_name,
               'employee_location', em.location,
               'dms_location', s.dms_location,
               'portal', s.portal,
               'invoice_count', COALESCE(s.invoice_count, 0),
               'last_invoice_date', s.last_invoice_date,
               'branch', m.branch,
               'note', m.note,
               'updated_at', m.updated_at,
               'updated_by', m.updated_by,
               'suggested_branch', COALESCE(em.location, s.dms_location)
             ) ORDER BY (m.branch IS NULL) DESC, COALESCE(m.branch, ''), c.sa_code)
        FROM codes c
        LEFT JOIN seen s ON s.sa_code = c.sa_code
        LEFT JOIN em ON em.sa_code = c.sa_code
        LEFT JOIN public.dms_sa_code_branches m ON m.sa_code = c.sa_code
    ), '[]'::jsonb),
    'branches', COALESCE((
      SELECT jsonb_agg(b ORDER BY b) FROM (
        -- One spelling per branch (Employee Master has both "jagatpura" and "Jagatpura").
        SELECT DISTINCT ON (upper(btrim(b))) btrim(b) AS b FROM (
          SELECT branch AS b FROM public.cash_book_branches
          UNION ALL SELECT branch FROM public.dms_sa_code_branches
          UNION ALL SELECT DISTINCT location FROM public.employee_master
          UNION ALL SELECT DISTINCT COALESCE(NULLIF(btrim(location), ''), branch) FROM public.psf_revenue_dms WHERE invoice_date >= v_from
        ) u WHERE NULLIF(btrim(b), '') IS NOT NULL
        ORDER BY upper(btrim(b)), (btrim(b) = initcap(btrim(b))) DESC, btrim(b)
      ) z
    ), '[]'::jsonb)
  ) INTO v;
  RETURN v;
END;
$$;

REVOKE ALL ON FUNCTION public.dms_sa_code_branch_overview(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dms_sa_code_branch_overview(integer) TO authenticated;

-- Set many SA codes at once: p_rows = [{"sa_code": "...", "branch": "...", "note": "..."}].
-- An empty branch clears that code's mapping. Returns {"saved": n, "cleared": n}.
CREATE OR REPLACE FUNCTION public.dms_sa_code_branch_bulk_set(p_rows jsonb)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  r jsonb;
  v_code text;
  v_branch text;
  v_actor text := COALESCE(public.cash_book_actor_label(), 'system');
  v_saved integer := 0;
  v_cleared integer := 0;
  n integer;
BEGIN
  IF NOT public.dms_sa_code_branch_can_edit() THEN
    RAISE EXCEPTION 'Only admins or users with Employees modify access can change the SA code branch map'
      USING ERRCODE = '42501';
  END IF;
  IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'rows must be a JSON array' USING ERRCODE = '22023';
  END IF;

  FOR r IN SELECT * FROM jsonb_array_elements(p_rows) LOOP
    v_code := public.dms_sa_code_key(r ->> 'sa_code');
    IF v_code IS NULL THEN
      CONTINUE;
    END IF;
    v_branch := NULLIF(regexp_replace(btrim(COALESCE(r ->> 'branch', '')), '\s+', ' ', 'g'), '');
    IF v_branch IS NULL THEN
      DELETE FROM public.dms_sa_code_branches WHERE sa_code = v_code;
      GET DIAGNOSTICS n = ROW_COUNT;
      v_cleared := v_cleared + n;
    ELSE
      -- Reuse the spelling of an existing branch name (Sitapura, not SITAPURA).
      SELECT x.b INTO v_branch FROM (
        SELECT branch AS b FROM public.cash_book_branches
        UNION ALL SELECT branch FROM public.dms_sa_code_branches
        UNION ALL SELECT location FROM public.employee_master
      ) x WHERE upper(btrim(x.b)) = upper(v_branch)
        ORDER BY (btrim(x.b) = initcap(btrim(x.b))) DESC LIMIT 1;
      v_branch := COALESCE(v_branch, NULLIF(regexp_replace(btrim(COALESCE(r ->> 'branch', '')), '\s+', ' ', 'g'), ''));
      INSERT INTO public.dms_sa_code_branches AS m (sa_code, branch, note, updated_by, updated_by_uid)
      VALUES (v_code, btrim(v_branch), NULLIF(btrim(COALESCE(r ->> 'note', '')), ''), v_actor, auth.uid())
      ON CONFLICT (sa_code) DO UPDATE
        SET branch = EXCLUDED.branch,
            note = CASE WHEN r ? 'note' THEN EXCLUDED.note ELSE m.note END,
            updated_at = now(),
            updated_by = EXCLUDED.updated_by,
            updated_by_uid = EXCLUDED.updated_by_uid
        WHERE m.branch IS DISTINCT FROM EXCLUDED.branch
           OR (r ? 'note' AND m.note IS DISTINCT FROM EXCLUDED.note);
      GET DIAGNOSTICS n = ROW_COUNT;
      v_saved := v_saved + n;
    END IF;
  END LOOP;

  RETURN jsonb_build_object('saved', v_saved, 'cleared', v_cleared);
END;
$$;

REVOKE ALL ON FUNCTION public.dms_sa_code_branch_bulk_set(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dms_sa_code_branch_bulk_set(jsonb) TO authenticated;

CREATE OR REPLACE FUNCTION public.dms_sa_code_branch_set(p_sa_code text, p_branch text, p_note text DEFAULT NULL)
RETURNS jsonb
LANGUAGE sql SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT public.dms_sa_code_branch_bulk_set(
    jsonb_build_array(jsonb_build_object('sa_code', p_sa_code, 'branch', p_branch, 'note', p_note)));
$$;

REVOKE ALL ON FUNCTION public.dms_sa_code_branch_set(text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dms_sa_code_branch_set(text, text, text) TO authenticated;

-- ---------------------------------------------------------------------------
-- Cash book: DMS invoices of a branch, segregated by SA code branch
-- Latest sheet row per invoice first, then its branch, so one invoice belongs to exactly one branch.
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.cash_book_dms_rows(text, date, date);
CREATE FUNCTION public.cash_book_dms_rows(p_branch text, p_from date, p_to date)
RETURNS TABLE (
  dms_row_id bigint,
  invoice_key text,
  invoice_number text,
  invoice_date date,
  customer_name text,
  customer_mobile text,
  vehicle_reg_no text,
  job_card_number text,
  sr_type text,
  invoice_amount numeric,
  is_cancelled boolean,
  uploaded_at timestamptz,
  sa_code text
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
  WITH latest AS MATERIALIZED (
    SELECT DISTINCT ON (upper(btrim(d.invoice_number)))
           d.*,
           public.dms_sa_code_key(COALESCE(NULLIF(btrim(d.employee_code), ''), d.sr_assigned_to)) AS sa_key
      FROM public.psf_revenue_dms d
     WHERE NULLIF(btrim(d.invoice_number), '') IS NOT NULL
       AND d.invoice_date BETWEEN p_from AND p_to
     ORDER BY upper(btrim(d.invoice_number)), d.updated_at DESC, d.id DESC
  ), groups AS MATERIALIZED (
    -- Resolve the branch once per (SA code, sheet location), not once per row.
    SELECT g.sa_key, g.location, g.branch,
           public.normalize_employee_location_key(
             COALESCE(m.branch, NULLIF(btrim(g.location), ''), g.branch)) AS branch_key
      FROM (SELECT DISTINCT l.sa_key, l.location, l.branch FROM latest l) g
      LEFT JOIN public.dms_sa_code_branches m ON m.sa_code = g.sa_key
  )
  SELECT d.id,
         upper(btrim(d.invoice_number)),
         btrim(d.invoice_number),
         d.invoice_date,
         COALESCE(NULLIF(btrim(concat_ws(' ', NULLIF(btrim(d.first_name), ''), NULLIF(btrim(d.last_name), ''))), ''),
                  NULLIF(btrim(d.account), '')),
         public.cash_book_normalize_mobile(COALESCE(NULLIF(btrim(d.contact_cell_phone), ''), NULLIF(btrim(d.account_phone_number), ''))),
         public.cash_book_normalize_reg(d.vehicle_registration_number),
         NULLIF(btrim(d.job_card_number), ''),
         NULLIF(btrim(d.sr_type), ''),
         round(COALESCE(d.total_invoice_amount, 0), 2),
         COALESCE(d.invoice_status, '') = 'Cancelled',
         d.updated_at,
         d.sa_key
    FROM latest d
    JOIN groups g
      ON g.sa_key IS NOT DISTINCT FROM d.sa_key
     AND g.location IS NOT DISTINCT FROM d.location
     AND g.branch = d.branch
    JOIN public.cash_book_branches b ON b.branch = p_branch
   WHERE g.branch_key = b.branch_key
$$;

REVOKE ALL ON FUNCTION public.cash_book_dms_rows(text, date, date) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- One live capture per DMS invoice across branches (an SA code moved to another branch must not let
-- the same invoice be captured twice).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cash_book_dms_captures_one_branch()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
AS $$
DECLARE
  v_other text;
BEGIN
  SELECT c.branch INTO v_other
    FROM public.cash_book_dms_captures c
   WHERE c.invoice_key = upper(btrim(NEW.invoice_number))
     AND c.status = 'captured'
     AND c.branch <> NEW.branch
   LIMIT 1;
  IF v_other IS NOT NULL THEN
    RAISE EXCEPTION 'invoice % is already captured in the % cash book; void it there first', NEW.invoice_number, v_other
      USING ERRCODE = '23505';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_cash_book_dms_captures_one_branch ON public.cash_book_dms_captures;
CREATE TRIGGER trg_cash_book_dms_captures_one_branch
  BEFORE INSERT ON public.cash_book_dms_captures
  FOR EACH ROW EXECUTE FUNCTION public.cash_book_dms_captures_one_branch();

COMMIT;
