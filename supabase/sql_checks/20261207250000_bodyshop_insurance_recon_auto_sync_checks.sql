-- DBL-0169 checks: insurance recon auto-sync (DO + ledger gaps)

SELECT EXISTS (
  SELECT 1 FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = 'sync_bodyshop_insurance_recon_for_card'
) AS sync_rpc_exists;

SELECT pg_get_functiondef(p.oid) LIKE '%_insurance_recon_post_ingest_card_sync%'
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = 'refresh_insurance_recon_match';

SELECT EXISTS (
  SELECT 1 FROM pg_trigger t
  JOIN pg_class c ON c.oid = t.tgrelid
  WHERE c.relname = 'bodyshop_repair_cards'
    AND t.tgname = 'trg_sync_bodyshop_insurance_recon_on_claim_link'
) AS claim_link_trigger_exists;