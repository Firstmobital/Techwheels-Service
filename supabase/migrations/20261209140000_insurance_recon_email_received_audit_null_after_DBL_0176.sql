-- DBL-0176 — Allow audit rows when reverting mailbox metadata to unknown (no fabricated after instant).

ALTER TABLE public.insurance_recon_email_received_audit
  ALTER COLUMN after_received_at DROP NOT NULL;

COMMENT ON COLUMN public.insurance_recon_email_received_audit.after_received_at IS
  'Null when correction restores unknown mailbox received (rollback of erroneous enrich).';