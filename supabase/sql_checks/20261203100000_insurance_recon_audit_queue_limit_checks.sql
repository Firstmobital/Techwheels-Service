-- DBL-0112: audit list cap 5000
SELECT pg_get_functiondef(p.oid) LIKE '%LIMIT 5000%' AS has_5000_limit
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public' AND p.proname = 'list_bodyshop_insurance_recon_audit';