-- Bajaj OC2269 two-tranche assertions (missing Oct insurer advisories scenario).
DO $$
DECLARE
  v_main numeric;
  v_gst numeric;
  v_tds numeric;
  v_eff_main numeric;
  v_eff_gst numeric;
  v_eff_tds numeric;
  v_sugg_main numeric;
  v_sugg_gst numeric;
  v_sugg_tds numeric;
  v_ref text;
  v_action text;
  v_kpi_rev text;
  v_dedup_rev text;
BEGIN
  -- Missing Oct insurer MAIN rows: only Nov GST_ONLY counts toward GST KPI.
  v_main := public.sum_insurance_recon_effective_component('Bajaj General|OC271401187000002269', 'MAIN');
  v_gst := public.sum_insurance_recon_effective_component('Bajaj General|OC271401187000002269', 'GST');
  v_tds := public.sum_insurance_recon_effective_component('Bajaj General|OC271401187000002269', 'TDS');
  IF abs(v_main) > 0.02 THEN
    RAISE EXCEPTION 'FAIL bajaj2269 phase-A effective MAIN expected 0 got %', v_main;
  END IF;
  IF abs(v_gst - 3794) > 0.02 THEN
    RAISE EXCEPTION 'FAIL bajaj2269 phase-A effective GST expected 3794 got %', v_gst;
  END IF;
  IF abs(v_tds) > 0.02 THEN
    RAISE EXCEPTION 'FAIL bajaj2269 phase-A effective TDS expected 0 got %', v_tds;
  END IF;

  SELECT effective_main, effective_gst, effective_tds, suggested_main, suggested_gst, suggested_tds,
         suggested_reference, action_code,
         integrity_flags->>'kpi_calculation_revision',
         integrity_flags->>'financial_duplicate_dedup_revision'
  INTO v_eff_main, v_eff_gst, v_eff_tds, v_sugg_main, v_sugg_gst, v_sugg_tds, v_ref, v_action, v_kpi_rev, v_dedup_rev
  FROM public.insurance_recon_claim_status
  WHERE match_key = 'Bajaj General|OC271401187000002269';

  IF v_dedup_rev IS DISTINCT FROM '20261205-dbl-0130' THEN
    RAISE EXCEPTION 'FAIL bajaj2269 dedup revision expected 20261205-dbl-0130 got %', v_dedup_rev;
  END IF;
  IF v_kpi_rev IS DISTINCT FROM '20261205-dbl-0128' THEN
    RAISE EXCEPTION 'FAIL bajaj2269 kpi revision expected 20261205-dbl-0128 got %', v_kpi_rev;
  END IF;

  -- KPI suggested_* should align with effective_* when dedup KPI active (UI parity backend).
  IF abs(COALESCE(v_sugg_main, 0) - COALESCE(v_eff_main, 0)) > 0.02
     OR abs(COALESCE(v_sugg_gst, 0) - COALESCE(v_eff_gst, 0)) > 0.02
     OR abs(COALESCE(v_sugg_tds, 0) - COALESCE(v_eff_tds, 0)) > 0.02 THEN
    RAISE EXCEPTION 'FAIL bajaj2269 suggested vs effective main/gst/tds = %/%/% vs %/%/%',
      v_sugg_main, v_sugg_gst, v_sugg_tds, v_eff_main, v_eff_gst, v_eff_tds;
  END IF;

  IF v_ref IS NOT NULL AND v_ref IS DISTINCT FROM 'SCBLN52026112100639324' THEN
    RAISE EXCEPTION 'FAIL bajaj2269 suggested_reference expected Nov UTR when set got %', v_ref;
  END IF;

  IF public.insurance_recon_matcher_version() <> 'v2' THEN
    RAISE EXCEPTION 'FAIL bajaj2269 matcher_version must remain v2 got %', public.insurance_recon_matcher_version();
  END IF;

  RAISE NOTICE 'PASS bajaj2269 phase-A missing_oct_insurer';

  -- Phase B: Dot canonical Oct insurer rows — MAIN monetary columns only; workbook GST in payload (no top-level gst_inr).
  PERFORM public.ingest_insurance_recon_event(
    '{"source_event_id":"golden:bajaj2269:dot-oct-820","event_type":"payment_advisory","insurer":"Bajaj General","claim_raw":"OC-27-1401-1870-00002269","claim_norm":"OC271401187000002269","match_key":"Bajaj General|OC271401187000002269","vehicle":"RJ60CB5762","evidence_type":"Insurer advice","payment_component":"MAIN","gross_inr":5913,"tds_inr":119,"net_inr":5794,"utr":"SCBLN52026101600760025","email_date_ist":"2026-10-17","payload":{"source_workbook":{"service_tax_gst_inr":1064,"payment_amt_inr":6858,"approval_amount_inr":6977,"bill_no":"EMBTAI2627007502","row":3}}}'::jsonb
  );
  PERFORM public.ingest_insurance_recon_event(
    '{"source_event_id":"golden:bajaj2269:dot-oct-821","event_type":"payment_advisory","insurer":"Bajaj General","claim_raw":"OC-27-1401-1870-00002269","claim_norm":"OC271401187000002269","match_key":"Bajaj General|OC271401187000002269","vehicle":"RJ60CB5762","evidence_type":"Insurer advice","payment_component":"MAIN","gross_inr":6989,"tds_inr":140,"net_inr":6849,"utr":"SCBLN52026101600760025","email_date_ist":"2026-10-17","payload":{"source_workbook":{"service_tax_gst_inr":1258,"row":4}}}'::jsonb
  );
  PERFORM public.ingest_insurance_recon_event(
    '{"source_event_id":"golden:bajaj2269:dot-oct-822","event_type":"payment_advisory","insurer":"Bajaj General","claim_raw":"OC-27-1401-1870-00002269","claim_norm":"OC271401187000002269","match_key":"Bajaj General|OC271401187000002269","vehicle":"RJ60CB5762","evidence_type":"Insurer advice","payment_component":"MAIN","gross_inr":8180,"tds_inr":164,"net_inr":8016,"utr":"SCBLN52026101600760025","email_date_ist":"2026-10-17","payload":{"source_workbook":{"service_tax_gst_inr":1472,"row":5}}}'::jsonb
  );

  PERFORM public.refresh_insurance_recon_match('Bajaj General|OC271401187000002269');

  v_main := public.sum_insurance_recon_effective_component('Bajaj General|OC271401187000002269', 'MAIN');
  v_gst := public.sum_insurance_recon_effective_component('Bajaj General|OC271401187000002269', 'GST');
  v_tds := public.sum_insurance_recon_effective_component('Bajaj General|OC271401187000002269', 'TDS');

  IF abs(v_main - 20659) > 0.02 THEN
    RAISE EXCEPTION 'FAIL bajaj2269 phase-B effective MAIN expected 20659 got %', v_main;
  END IF;
  IF abs(v_tds - 423) > 0.02 THEN
    RAISE EXCEPTION 'FAIL bajaj2269 phase-B effective TDS expected 423 got %', v_tds;
  END IF;

  IF abs(v_gst - 3794) > 0.02 THEN
    RAISE EXCEPTION 'FAIL bajaj2269 phase-B effective GST expected 3794 got %', v_gst;
  END IF;

  SELECT suggested_reference INTO v_ref
  FROM public.insurance_recon_claim_status
  WHERE match_key = 'Bajaj General|OC271401187000002269';
  IF v_ref IS NOT NULL AND v_ref IS DISTINCT FROM 'SCBLN52026101600760025' THEN
    RAISE EXCEPTION 'FAIL bajaj2269 phase-B suggested_reference expected Oct UTR when set got %', v_ref;
  END IF;

  RAISE NOTICE 'PASS bajaj2269 phase-B with_oct_insurer_auto_recalc';
END $$;