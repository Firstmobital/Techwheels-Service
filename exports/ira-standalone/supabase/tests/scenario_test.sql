\set ON_ERROR_STOP 1
\set QUIET 1
-- people: 1 sales, 2 accounts exec, 3 accounts manager, 4 insurance manager
INSERT INTO auth.users VALUES ('00000000-0000-0000-0000-000000000001'),('00000000-0000-0000-0000-000000000002'),('00000000-0000-0000-0000-000000000003'),('00000000-0000-0000-0000-000000000004');
INSERT INTO users(id) SELECT id FROM auth.users;
INSERT INTO employee_master(employee_code,employee_name,location) VALUES ('E1','Sales','Sitapura'),('E2','AccExec','Sitapura'),('E3','AccMgr','Sitapura'),('E4','InsMgr','Sitapura');
INSERT INTO user_employee_links(user_id,employee_code) VALUES ('00000000-0000-0000-0000-000000000001','E1'),('00000000-0000-0000-0000-000000000002','E2'),('00000000-0000-0000-0000-000000000003','E3'),('00000000-0000-0000-0000-000000000004','E4');
INSERT INTO user_module_permissions(user_id,module_id,can_view,can_modify)
 SELECT u::uuid, m.id, true, true FROM (VALUES ('00000000-0000-0000-0000-000000000001','insurance_renewal_accounts'),
 ('00000000-0000-0000-0000-000000000002','ira_accounts'),('00000000-0000-0000-0000-000000000003','ira_accounts_manager'),('00000000-0000-0000-0000-000000000004','ira_insurance_manager')) v(u,n) JOIN modules m ON m.name=v.n;
CREATE FUNCTION pg_temp.as_(n int) RETURNS void LANGUAGE sql AS $$ SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000000000'||n,false) $$;
CREATE FUNCTION pg_temp.expect_err(q text, pat text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN EXECUTE q; RETURN 'NO ERROR (bad): ' || q;
EXCEPTION WHEN others THEN RETURN CASE WHEN SQLERRM ~* pat THEN 'ok: ' || SQLERRM ELSE 'WRONG ERROR: ' || SQLERRM END; END $$;
SET ROLE authenticated;
\echo == sales submits renewal with two receipts
SELECT pg_temp.as_(1);
SELECT (ira_submit_renewal('{"insurer_name":"BAJAJ","policy_no":"OG-1","start_date":"2026-12-17","customer_name":"Naveen","gross_premium":12988,"claims":[{"amount":11500,"utr":"UTR1","mode":"UPI"},{"amount":300,"utr":"UTR2","mode":"UPI"}]}')->>'renewal_id')::bigint AS r \gset
SELECT pg_temp.expect_err('SELECT ira_verify_claim(1, ''x'')', 'Only accounts');
\echo == discount 1188 (9.1%) auto-approved; status before verification
SELECT ira_request_discount(:r, 1188, 'dealer_borne', 'dealer discount');
SELECT recon_status, expected, reported, verified_total, discount_approved, outstanding FROM ira_renewal_ledger WHERE id=:r;
\echo == accounts exec verifies UTR1, rejects UTR2
SELECT pg_temp.as_(2);
SELECT pg_temp.expect_err('SELECT ira_verify_claim(1, '''')', 'how you checked');
SELECT ira_verify_claim(1, 'HDFC statement 17-Dec');
SELECT ira_reject_claim(2, 'Screenshot shows failed');
SELECT pg_temp.expect_err('SELECT ira_verify_claim(1, ''again'')', 'not waiting');
SELECT recon_status, reported, verified_total, bank_verified, discount_approved, outstanding FROM ira_renewal_ledger WHERE id=:r;
\echo == sales cannot edit a verified receipt; cannot verify own (exec entered direct receipt is verified)
SELECT pg_temp.as_(1);
SELECT pg_temp.expect_err('SELECT ira_update_payment_claim(1, ''{"amount":1}'', ''x'')', 'unverified receipt');
SELECT ira_add_payment_claim(:r, '{"amount":300,"utr":"UTR3","mode":"UPI"}') AS c3 \gset
SELECT pg_temp.expect_err('SELECT ira_update_payment_claim(' || :c3 || ', ''{"status":"verified"}'', ''x'')', 'Verify / Reject');
SELECT pg_temp.as_(2);
SELECT ira_verify_claim(:c3, 'HDFC statement');
SELECT recon_status, verified_total, outstanding FROM ira_renewal_ledger WHERE id=:r;
\echo == refund: insurance mgr approves, exec pays, same person cannot verify, manager verifies
SELECT pg_temp.as_(1);
SELECT ira_request_refund(:r, '{"amount":200,"refund_type":"insurer_discount","reason":"OD discount","beneficiary_name":"Naveen","account_no":"123456789","ifsc":"HDFC0001234"}') AS f \gset
SELECT pg_temp.as_(4);
SELECT ira_decide_refund(:f, true, 200, 'ok');
SELECT pg_temp.as_(2);
SELECT pg_temp.expect_err('SELECT ira_record_refund_payment(' || :f || ', ''{"amount":200}'')', 'UTR');
SELECT ira_record_refund_payment(:f, '{"amount":200,"utr":"RF1","paid_from":"HDFC current"}') AS rp \gset
SELECT pg_temp.expect_err('SELECT ira_verify_refund_payment(' || :rp || ', ''seen'')', 'Another person');
SELECT pg_temp.as_(3);
SELECT ira_verify_refund_payment(:rp, 'Debit seen in HDFC 18-Dec');
SELECT status FROM ira_refunds WHERE id=:f;
\echo == close, un-verify reopens
SELECT ira_close_renewal(:r);
SELECT status FROM ira_renewals WHERE id=:r;
SELECT pg_temp.as_(2);
SELECT pg_temp.expect_err('SELECT ira_unverify_claim(1, ''x'')', 'accounts manager');
SELECT pg_temp.as_(3);
SELECT ira_unverify_claim(:c3, 'wrong entry');
SELECT status FROM ira_renewals WHERE id=:r;
SELECT recon_status, verified_total, outstanding FROM ira_renewal_ledger WHERE id=:r;
\echo == direct-to-insurer receipt by accounts on a 2nd case; cancel blocked while verified
SELECT pg_temp.as_(1);
SELECT (ira_submit_renewal('{"insurer_name":"ORIENTAL","policy_no":"P2","start_date":"2026-12-17","customer_name":"Shivram","gross_premium":7772}')->>'renewal_id')::bigint AS r2 \gset
SELECT pg_temp.as_(2);
SELECT ira_record_direct_receipt(:r2, 'direct_insurer', 7772, 'INS-RCPT-9', 'Insurer receipt');
SELECT recon_status, direct_verified, outstanding FROM ira_renewal_ledger WHERE id=:r2;
SELECT pg_temp.as_(4);
SELECT pg_temp.expect_err('SELECT ira_cancel_renewal(' || :r2 || ', ''dup'')', 'Un-verify');
\echo == audit rows, anon blocked, settings
RESET ROLE;
SELECT entity, action, count(*) FROM ira_audit_log GROUP BY 1,2 ORDER BY 1,2;
SELECT has_function_privilege('anon','ira_verify_claim(bigint,text)','EXECUTE') AS anon_exec, has_table_privilege('authenticated','ira_payment_claims','INSERT') AS auth_insert;
