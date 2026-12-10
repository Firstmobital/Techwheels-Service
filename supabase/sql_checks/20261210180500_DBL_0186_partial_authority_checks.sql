-- DBL-0186 partial-advisory authority alignment (golden: Tata AIG|TP20044608)
SELECT 'partial_authority_revision' AS check_name,
  public.insurance_recon_partial_authority_revision() = '20261210-dbl-0186' AS ok;

SELECT 'tp20044608_utr' AS check_name,
  public.insurance_recon_resolve_advice_utr('Tata AIG|TP20044608') = 'DEUTH00633903112X' AS ok;

SELECT 'tp20044608_integrity' AS check_name,
  NOT coalesce((cs.integrity_flags->>'gst_double_count_risk')::boolean, false) AS no_gst_double_count,
  coalesce((cs.integrity_flags->>'partial_advisory_authority')::boolean, false) AS partial_authority,
  coalesce((cs.integrity_flags->>'gst_component_unresolved')::boolean, false) AS gst_unresolved,
  cs.action_code,
  cs.suggested_reference
FROM public.insurance_recon_claim_status cs
WHERE cs.match_key = 'Tata AIG|TP20044608';

SELECT 'tp20044608_event_partial_financial' AS check_name,
  public.insurance_recon_event_partial_validated_financial(3232) AS event_3232;

SELECT 'tp20044608_mail_do' AS check_name,
  public._insurance_recon_effective_mail_do('Tata AIG|TP20044608') AS mail_do;