-- Legacy cards (as production looks BEFORE the migration) to test the backfill and the
-- stale-card closure. Fake data. Loaded after 00_stub_schema.sql, before the migrations.
\set ON_ERROR_STOP 1

INSERT INTO public.bodyshop_repair_cards (id, job_card_no, reg_number, customer_name, customer_type, branch, current_stage, operational_stage, overall_status, received_at, created_at)
VALUES
 (901, 'JC-MBTPLT-JP1-2627-000901', 'RJ14AB0901', 'RAMESH KUMAR', 'individual', 'JP1', 11, 11, 'active', '2026-12-01 10:00+05:30', '2026-12-01 10:00+05:30'),
 (902, 'JC-MBTPLT-JP1-2627-000902', 'RJ14AB0902', 'SUNITA SHARMA', 'cash',      'JP1', 14, 14, 'active', '2026-12-02 10:00+05:30', '2026-12-02 10:00+05:30'),
 (903, 'JC-MBTPLT-JP1-2627-000903', 'RJ14AB0903', 'GVHFGJG',      NULL,         'JP1',  7,  7, 'active', '2026-12-03 10:00+05:30', '2026-12-03 10:00+05:30'),
 (904, 'JC-MBTPLT-JP1-2627-000904', 'RJ14AB0904', 'OLD CUSTOMER', 'firm',       'JP1', 17, 17, 'active', '2026-09-01 10:00+05:30', '2026-09-01 10:00+05:30'),
 (905, 'JC-MBTPLT-JP1-2627-000905', 'RJ14AB0905', 'NEW CUSTOMER', 'individual', 'JP1', 18, 18, 'active', '2026-11-20 10:00+05:30', '2026-11-20 10:00+05:30'),
 (906, 'JC-MBTPLT-JP1-2627-000906', 'RJ14AB0906', 'DONE ALREADY', 'individual', 'JP1', 18, 18, 'delivered', '2026-08-01 10:00+05:30', '2026-08-01 10:00+05:30');

ALTER TABLE public.bodyshop_repair_cards DISABLE TRIGGER t_touch_updated_at;
UPDATE public.bodyshop_repair_cards SET updated_at = created_at;
ALTER TABLE public.bodyshop_repair_cards ENABLE TRIGGER t_touch_updated_at;

INSERT INTO public.bodyshop_repair_card_stage_history (repair_card_id, from_stage, to_stage, source, created_at) VALUES
 (901, 1, 6,  'direct_update', '2026-12-01 12:00+05:30'),
 (901, 6, 10, 'direct_update', '2026-12-02 11:00+05:30'),
 (901, 10, 11, 'direct_update', '2026-12-02 15:00+05:30'),
 (902, 1, 14, 'direct_update', '2026-12-05 09:30+05:30');
