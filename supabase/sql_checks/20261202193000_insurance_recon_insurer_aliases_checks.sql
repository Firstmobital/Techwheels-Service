SELECT public.normalize_insurer_for_recon('BAJAJ ALLIANZ') = 'Bajaj General' AS bajaj_alias;
SELECT public.normalize_insurer_for_recon('go digit general insurance') = 'Go Digit' AS godigit_alias;
SELECT count(*)::int >= 20 AS alias_seed_rows FROM public.insurance_recon_insurer_aliases;