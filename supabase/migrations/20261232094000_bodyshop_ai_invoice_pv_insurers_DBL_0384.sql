-- DBL-0384: PV billing facts of the invoice employee, read from our own PV invoices (Oct to Dec 2026): name, GSTIN and Jaipur office of
-- 18 insurers as printed there, and the labour code OTFIT. Data only; safe to run twice. DBL-0381 had the EV offices as a first guess.
-- Not in the list: Zuno and the Mumbai office of National (billed to another state).
-- Rollback: UPDATE bodyshop_ai_invoice_settings SET pv_labour_code = NULL; DELETE FROM bodyshop_ai_invoice_insurers WHERE vehicle_kind = 'PV';
BEGIN;
INSERT INTO public.bodyshop_ai_invoice_insurers (vehicle_kind, account, gstin, app_words, sr_match, address_search, address_match) VALUES
  ('PV', 'ICICI LOMBARD GENERAL INSURANCE CO LTD', '08AAACI7904G1ZN', '{icici}', 'ICICI', '10TH FLOOR UNIT NO.1003*', '10TH FLOOR,? UNIT NO.1003 TO 1008'),
  ('PV', 'M/S THE NEW INDIA ASSURANCE CO. LTD', '08AAACN4165C2ZQ', '{new india}', 'NEW INDIA', '2nd FLOOR, NEHRU PLACE*', '2nd FLOOR ?,? ?NEHRU PLACE'),
  ('PV', 'THE ORIENTAL INSURANCE COMPANY LIMITED', '08AAACT0627R3ZX', '{oriental}', 'ORIENTAL', '9TH AND 10TH FLOOR, NBCC*', '9TH AND 10TH FLOOR, NBCC CENTER, SAHAKAR'),
  ('PV', 'M/S ROYAL SUNDARAM GEN.INSURANCE CO.LTD', '08AABCR7106G1ZJ', '{royal sundaram}', 'ROYAL SUNDARAM', '607,611, TRIMURTY*', '607,611, TRIMURTY V JAI CITY POINT'),
  ('PV', 'M/S BAJAJ GENERAL INSURANCE LIMITED', '08AABCB5730G1ZX', '{bajaj}', 'BAJAJ', '2ND AND 3RD FLOOR*HATHROI*', '2ND AND 3RD FLOOR,? 4,*,? HATHROI FORT'),
  ('PV', 'HDFC ERGO GENERAL INSURANCE COMPANY LIMITED', '08AABCL5045N1Z8', '{hdfc}', 'HDFC', '2ND FLOOR, SF6 TO SF-12*', '2ND FLOOR, SF6 TO SF-12, GT GALLERIA'),
  ('PV', 'M/S UNIVERSAL SOMPO GENERAL INS.CO.LTD', '08AAACU8917F1Z6', '{sompo}', 'SOMPO', 'GROUND FLOOR 29-B*', 'GROUND FLOOR 29-B WHITESAPPHIRE'),
  ('PV', 'TATA AIG GENERAL INSURANCE COMPANY LIMITED', '08AABCT3518Q1ZW', '{tata aig}', 'TATA AIG', '1ST FLOOR, PLOT NO C 93*', '1ST FLOOR, PLOT NO C 93 & C 94, OFFICE NO -101-103'),
  ('PV', 'M/S UNITED INDIA INSURANCE CO.LTD', '08AAACU5552C1ZJ', '{united india}', 'UNITED INDIA', 'SAHARA CHAMBERS*', 'SAHARA CHAMBERS, FLOOR NO-2, TONK ROAD'),
  ('PV', 'M/S SBI GENERAL INSURANCE CO.LTD', '08AAMCS8857L1ZC', '{sbi}', 'SBI', '2ND FLOOR, SB-56*', '2ND FLOOR, SB-56, PAVILION, BAPU NAGAR'),
  ('PV', 'M/S CHOLA MS GIC LTD', '08AABCC6633K7ZD', '{chola,cholamandalam}', 'CHOLA', 'E-52 SECOND FLOOR*', 'E-52 SECOND FLOOR CHITRANJAN MARG'),
  ('PV', 'ACKO GENERAL INSURANCE LIMITED', '08AAOCA9055C1ZJ', '{acko}', 'ACKO', '2ND FLOOR, A-660*', '2ND FLOOR, A-660, PINK HIVE'),
  ('PV', 'M/S IFFCO TOKIO GIC LTD.', '08AAACI7573H2ZB', '{iffco}', 'IFFCO', '101,FIRST FLOOR ARG*', '101,FIRST FLOOR ARG CORPORATE PARK'),
  ('PV', 'GENERALI CENTRAL INSURANCE COMPANY LIMITED', '08AABCF0191R1Z9', '{generali}', 'GENERALI', '2ND FLOOR ROYAL WORLD*', '2ND FLOOR ROYAL WORLD OPP CITY CENTER'),
  ('PV', 'GO DIGIT GENERAL INSURANCE LIMITED', '08AACCO4128Q1Z0', '{digit}', 'DIGIT', '701, MANGLAM AMBITION*', '701, MANGLAM AMBITION MA ?LL'),
  ('PV', 'LIBERTY GENERAL INSURANCE LIMITED', '08AABCL9950A1ZL', '{liberty}', 'LIBERTY', 'MANUPASNA PLAZA*', 'MANUPASNA PLAZA,OFFICENO-8,9&10'),
  ('PV', 'MAGMA GENERAL INSURANCE LTD', '08AAGCM1685C1ZJ', '{magma}', 'MAGMA', '1ST FLOOR, GEM TOWER*', '1ST FLOOR, GEM TOWER, PLOT NO. 42-A'),
  ('PV', 'SHRIRAM GENERAL INSURANCE COMPANY LIMITED', '08AAKCS2509K1Z3', '{shriram,shri ram}', 'SHRI ?RAM', 'E-8 , RIICO*', 'E-8 , RIICO INDUSTRIAL AREA SITAPURA')
ON CONFLICT (vehicle_kind, gstin) DO UPDATE SET account = excluded.account, app_words = excluded.app_words, sr_match = excluded.sr_match, address_search = excluded.address_search, address_match = excluded.address_match;
UPDATE public.bodyshop_ai_invoice_settings SET pv_labour_code = 'OTFIT', updated_at = now() WHERE id = 1;
-- National is billed to its Mumbai office on PV invoices, not to the Jaipur one: staff until that is settled.
UPDATE public.bodyshop_ai_invoice_insurers SET is_active = false WHERE vehicle_kind = 'PV' AND account = 'NATIONAL INSURANCE COMPANY LIMITED';
COMMIT;
