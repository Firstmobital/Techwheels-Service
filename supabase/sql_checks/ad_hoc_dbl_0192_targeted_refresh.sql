\set ON_ERROR_STOP on
SET statement_timeout = '300s';

\echo '=== Before counts ==='
SELECT count(*) AS nocard_all FROM insurance_recon_claim_status WHERE repair_card_id IS NULL AND action_code = 'NO_CARD';
SELECT count(*) AS validated_nocard FROM insurance_recon_claim_status cs
WHERE cs.repair_card_id IS NULL AND public.bodyshop_recon_has_validated_payment_advice(cs.match_key);

\echo '=== Targeted refresh: same-claim + United India regression keys ==='
SELECT set_config('bodyshop.insurance_recon_skip_auto_sync', '1', true);

SELECT public.refresh_insurance_recon_match(match_key)
FROM (VALUES
  ('ICICI Lombard|MOT17728847'),
  ('ICICI Lombard|MOT18202426'),
  ('Liberty General Insurance|200102201126110170701'),
  ('Liberty General|200102201126110170701'),
  ('Magma General Insurance|C1274101128395'),
  ('Magma General Insurance|C1274114103600'),
  ('Tata AIG|3001341668'),
  ('Tata AIG|TP20031970'),
  ('United India|1404063126C050073001'),
  ('United India|1414013126C050066001'),
  ('United India|2230003125C065644001'),
  ('United India|0209003126C051253001'),
  ('United India|0209003124C084775001'),
  ('United India|0209003126C052064001')
) v(match_key);

SELECT set_config('bodyshop.insurance_recon_skip_auto_sync', '0', true);

\echo '=== After targeted keys ==='
SELECT match_key, repair_card_id, action_code FROM insurance_recon_claim_status
WHERE match_key IN (
  'ICICI Lombard|MOT17728847','United India|1404063126C050073001','United India|1414013126C050066001',
  'Tata AIG|TP20031970','Magma General Insurance|C1274114103600'
);