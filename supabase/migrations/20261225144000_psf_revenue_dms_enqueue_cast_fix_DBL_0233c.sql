-- DBL-0233c: Explicit casts in downstream queue enqueue (NULL type inference).

CREATE OR REPLACE FUNCTION public.psf_revenue_dms_enqueue_downstream_queue(p_job_card_numbers text[])
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_count integer := 0;
BEGIN
  IF p_job_card_numbers IS NULL OR array_length(p_job_card_numbers, 1) IS NULL THEN
    RETURN 0;
  END IF;

  INSERT INTO public.psf_revenue_dms_downstream_queue AS q (job_card_number, requested_at, completed_at, attempt_count, last_error)
  SELECT DISTINCT upper(btrim(jc)), now(), NULL::timestamptz, 0, NULL::text
  FROM unnest(p_job_card_numbers) AS u(jc)
  WHERE NULLIF(btrim(jc), '') IS NOT NULL
  ON CONFLICT (job_card_number) DO UPDATE SET
    requested_at = EXCLUDED.requested_at,
    completed_at = NULL::timestamptz,
    attempt_count = 0,
    last_error = NULL::text;

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;