-- WARRANTY-001: FSB Settlement Data carries both FSB and PDI settlements.
-- Service type 001/002/003 (stored as "0001"–"0003") = FSB, 004 = PDI.
-- Derived column so every upload is classified automatically; the import code never writes it.
-- Already applied to production on 2026-12-12 (idempotent).
ALTER TABLE public.warranty_fsb_settlement_data
  ADD COLUMN IF NOT EXISTS category text GENERATED ALWAYS AS (
    CASE ltrim(btrim(source_row_data->>'service_type'), '0')
      WHEN '1' THEN 'FSB'
      WHEN '2' THEN 'FSB'
      WHEN '3' THEN 'FSB'
      WHEN '4' THEN 'PDI'
      ELSE NULL
    END
  ) STORED;

CREATE INDEX IF NOT EXISTS warranty_fsb_settlement_data_category_idx
  ON public.warranty_fsb_settlement_data (category);

COMMENT ON COLUMN public.warranty_fsb_settlement_data.category IS
  'Derived from service_type: 001/002/003 (or 0001-0003) = FSB, 004 = PDI';
