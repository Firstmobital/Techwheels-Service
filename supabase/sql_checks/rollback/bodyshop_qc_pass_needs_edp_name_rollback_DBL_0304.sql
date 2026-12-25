-- Rollback for DBL-0304: switch the QC-pass EDP check off (the trigger is disabled, not removed; no data changes).
SET LOCAL lock_timeout = '10s';
ALTER TABLE public.bodyshop_repair_cards DISABLE TRIGGER bodyshop_repair_cards_qc_pass_needs_edp_trg;
