-- DBL-0275 authority closure smoke checks (local / post-apply)

SELECT public.insurance_recon_authority_closure_revision() AS revision;

-- Graph supersession dry shape for Tata golden claim (no-op if already applied)
SELECT public.insurance_recon_apply_graph_supersession('Tata AIG|TP20038298') AS tp_graph;

SELECT public.refresh_insurance_recon_match('Tata AIG|TP20038298');

SELECT
  public._insurance_recon_effective_mail_do('Tata AIG|TP20038298') AS tp_mail_do,
  public.insurance_recon_partial_do_bridge_excess_inr('Tata AIG|TP20038298') AS tp_bridge;

SELECT public.insurance_recon_liability_corroborates_bank_advice(425) AS ui_425_corroborated;

SELECT public.refresh_insurance_recon_match('United India|1406003126C050201001');

SELECT
  public.bodyshop_recon_has_validated_payment_advice('United India|1406003126C050201001') AS ui_has_advice,
  public.sum_insurance_recon_effective_component('United India|1406003126C050201001', 'MAIN') AS ui_eff_main;