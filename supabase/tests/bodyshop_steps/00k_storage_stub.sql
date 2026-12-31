-- storage.objects as far as DBL-0397 needs it; the papers table gets row security as in production
CREATE SCHEMA IF NOT EXISTS storage;
CREATE TABLE IF NOT EXISTS storage.objects (id bigserial PRIMARY KEY, bucket_id text, name text);
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bodyshop_repair_card_documents ENABLE ROW LEVEL SECURITY;
GRANT USAGE ON SCHEMA storage TO authenticated;
GRANT SELECT, INSERT ON storage.objects TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.bodyshop_repair_card_documents TO authenticated;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA storage TO authenticated;
GRANT USAGE ON SEQUENCE public.bodyshop_repair_card_documents_id_seq TO authenticated;
CREATE UNIQUE INDEX IF NOT EXISTS t_card_doc_key ON public.bodyshop_repair_card_documents (repair_card_id, doc_key);
