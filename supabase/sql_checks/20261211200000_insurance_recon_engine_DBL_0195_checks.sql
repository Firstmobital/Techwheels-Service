-- DBL-0195 closure: alias match_key pick + orphan JC claim compatibility
\set ON_ERROR_STOP on

SELECT (
  SELECT match_key
  FROM public.bodyshop_recon_pick_sync_claim_row_for_card(1337)
) = 'Magma General Insurance|C1274114104574' AS magma_pick_ok;

SELECT public.insurance_recon_repair_card_claim_compatible(1308, 'MTNDCR968461') AS acko_orphan_link_ok;

SELECT public.insurance_recon_repair_card_claim_compatible(1375, 'PV01364342') AS magma_typo_orphan_ok;