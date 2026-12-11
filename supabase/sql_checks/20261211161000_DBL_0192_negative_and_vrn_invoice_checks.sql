\set ON_ERROR_STOP on

\echo '=== Negative: Tata TP20031970 insurer namespace conflict (must stay NO_CARD) ==='
SELECT cs.match_key, cs.repair_card_id, cs.action_code
FROM insurance_recon_claim_status cs WHERE cs.match_key = 'Tata AIG|TP20031970';

\echo '=== Negative: TP20031970 card is United India on file ==='
SELECT id, insurance_company, claim_intimation_no FROM bodyshop_repair_cards WHERE id = 1543;

\echo '=== VRN + mailbox invoice (7 audit candidates) ==='
WITH mb AS (
  SELECT DISTINCT ON (public._recon_reg_norm(e.vehicle))
    public._recon_reg_norm(e.vehicle) AS rn,
    nullif(btrim(e.payload->'extracted_payment'->>'invoice'), '') AS inv
  FROM insurance_recon_events e
  WHERE e.event_type = 'mailbox_evidence' AND nullif(btrim(e.payload->'extracted_payment'->>'invoice'), '') IS NOT NULL
)
SELECT mb.rn, mb.inv, s.repair_card_id, c.reg_number,
  public._recon_reg_norm(c.reg_number) = mb.rn AS vrn_ok,
  (SELECT count(DISTINCT s2.repair_card_id) FROM bodyshop_settlements s2 WHERE upper(s2.invoice_number)=upper(mb.inv)) AS cards_per_inv
FROM mb
JOIN bodyshop_settlements s ON upper(s.invoice_number) = upper(mb.inv)
JOIN bodyshop_repair_cards c ON c.id = s.repair_card_id
WHERE mb.inv IN (
  SELECT DISTINCT nullif(btrim(e.payload->'extracted_payment'->>'invoice'), '')
  FROM insurance_recon_events e
  WHERE e.event_type = 'mailbox_evidence'
    AND nullif(btrim(e.payload->'extracted_payment'->>'invoice'), '') IS NOT NULL
  INTERSECT
  SELECT s2.invoice_number FROM bodyshop_settlements s2
);

\echo '=== Linked sample regression (50 recent links unchanged) ==='
SELECT count(*) AS still_linked FROM insurance_recon_claim_status WHERE repair_card_id IS NOT NULL;

\echo '=== Card 1303 mailbox-only (no operational match_key) ==='
SELECT count(*) FROM insurance_recon_events WHERE payload->'extracted_payment'->>'invoice' = 'EMBTAI2627008465';
SELECT count(*) FROM insurance_recon_claim_status WHERE repair_card_id = 1303;