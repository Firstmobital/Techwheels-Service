-- CRE Incentive module removed from the app; drop its settings table.
-- Rows at time of drop (for reference / restore):
--   both_self_rate        = 125
--   both_other_rate       = 150
--   mixed_rate            = 125
--   self_service_aliases  = techwheels,first mobital,paid service,free service
DROP TABLE IF EXISTS public.cre_incentive_settings;
