# Insurance Renewal Accounts — mockup

Clickable design mockup (sample data only) for the Insurance Renewal & Accounts Reconciliation module.
Live canvas: https://claude.ai/artifact/9MJU9FvNpb8pCwqonwBTer

Screens: Main (dashboard), NewEntry (desktop), NewEntryMobile (salesperson phone), Renewals (+ customer ledger),
BankStatement (Payment Inbox feed + statement upload), Reconciliation, Unidentified, Refunds, Reports.

Payment Inbox integration: bank credits are read from the existing `incoming_payments` table
(techwheels.in › admin › ops-billing › payment-inbox, Supabase project "tata cars"). Confirming a match writes
`insurance_renewal_record_id` + category back to that row so a credit cannot be claimed twice.
