#!/usr/bin/env bash
# Runs the Bodyshop steps v1 migrations + tests on a throwaway LOCAL Postgres database.
# Never point this at production.
# Connection comes from the usual libpq variables, e.g.
#   PGHOST=localhost PGPORT=5432 PGUSER=postgres bash supabase/tests/bodyshop_steps/run_local.sh
set -euo pipefail
cd "$(dirname "$0")/../../.."
DB="bodyshop_steps_test"
psql -d postgres -X -q -v ON_ERROR_STOP=1 -c "DROP DATABASE IF EXISTS $DB" -c "CREATE DATABASE $DB"
run() { psql -d "$DB" -X -q -v ON_ERROR_STOP=1 -f "$1" > /dev/null; echo "ok  $1"; }
run supabase/tests/bodyshop_steps/00_stub_schema.sql
run supabase/tests/bodyshop_steps/05_seed_legacy.sql
run supabase/migrations/20261219100000_bodyshop_steps_v1_schema.sql
run supabase/migrations/20261219110000_bodyshop_steps_v1_close_stale_cards.sql
run supabase/migrations/20261219120000_bodyshop_steps_v1_manager_control.sql
run supabase/migrations/20261219130000_bodyshop_steps_v1_floor_app.sql
run supabase/migrations/20261219140000_bodyshop_steps_v1_automation.sql
run supabase/migrations/20261219150000_bodyshop_steps_v1_reinspection_email.sql
run supabase/migrations/20261220100000_bodyshop_floor_v2.sql
run supabase/migrations/20261220110000_bodyshop_floor_v2_alerts.sql
run supabase/migrations/20261220120000_bodyshop_floor_v2_grants.sql
run supabase/migrations/20261220130000_insurance_recon_events_claim_norm_idx.sql
run supabase/migrations/20261220140000_bodyshop_floor_board_speed.sql
run supabase/migrations/20261220150000_bodyshop_write_guard_any_order.sql
run supabase/migrations/20261221100000_bodyshop_step2_estimate_file.sql
run supabase/migrations/20261222100000_bodyshop_step_board_speed.sql
run supabase/migrations/20261222130000_bodyshop_floor_qc_save_fix.sql
run supabase/migrations/20261224110000_bodyshop_floor_board_speed2_DBL_0222.sql
run supabase/migrations/20261224150000_bodyshop_floor_set_floor_DBL_0226.sql
run supabase/migrations/20261224170000_bodyshop_floor_work_limits_DBL_0228.sql
run supabase/migrations/20261224190000_bodyshop_floor_extra_workers_DBL_0230.sql
run supabase/migrations/20261224200000_bodyshop_floor_worker_helper_separate_DBL_0234.sql
run supabase/tests/bodyshop_steps/45_stub_survey_bypass.sql
run supabase/migrations/20261224210000_bodyshop_admin_bypass_customer_survey_approval_DBL_0235.sql
run supabase/migrations/20261224220000_bodyshop_survey_bypass_hardening_DBL_0236.sql
run supabase/migrations/20261225150000_bodyshop_floor_fitting_before_rubbing_DBL_0238.sql
run supabase/migrations/20261231130000_bodyshop_auto_deliver_fully_paid_DBL_0257.sql
run supabase/migrations/20261231140000_bodyshop_auto_deliver_do_received_DBL_0259.sql
run supabase/migrations/20261231150000_bodyshop_customer_step_updates_DBL_0263.sql
run supabase/migrations/20261231160000_bodyshop_floor_admin_edit_any_time_DBL_0267.sql
run supabase/migrations/20261231170000_bodyshop_admin_send_back_cash_floor_DBL_0268.sql
run supabase/migrations/20261231180000_bodyshop_reinspection_before_invoice_DBL_0269.sql
run supabase/migrations/20261231200000_bodyshop_docs_back_insurance_mandatory_DBL_0275.sql
run supabase/tests/bodyshop_steps/00c_surveyor_pick_stub.sql
run supabase/migrations/20261231310000_bodyshop_card_surveyor_email_DBL_0300.sql
run supabase/tests/bodyshop_steps/00d_claim_intimation_stub.sql
run supabase/migrations/20261231330000_bodyshop_claim_intimation_mail_DBL_0302.sql
run supabase/migrations/20261231340000_bodyshop_policy_type_mandatory_DBL_0303.sql
run supabase/migrations/20261231320000_bodyshop_step6_floor_incharge_owner_DBL_0301.sql
run supabase/migrations/20261231350000_bodyshop_qc_pass_needs_edp_name_DBL_0304.sql
# migrations must be safe to re-run
run supabase/migrations/20261219100000_bodyshop_steps_v1_schema.sql
run supabase/migrations/20261219140000_bodyshop_steps_v1_automation.sql
run supabase/migrations/20261219150000_bodyshop_steps_v1_reinspection_email.sql
run supabase/migrations/20261220100000_bodyshop_floor_v2.sql
run supabase/migrations/20261220110000_bodyshop_floor_v2_alerts.sql
run supabase/migrations/20261220140000_bodyshop_floor_board_speed.sql
run supabase/migrations/20261220150000_bodyshop_write_guard_any_order.sql
# the schema re-run above puts back the old step function: apply the later change again
run supabase/migrations/20261221100000_bodyshop_step2_estimate_file.sql
run supabase/migrations/20261221100000_bodyshop_step2_estimate_file.sql
run supabase/migrations/20261222100000_bodyshop_step_board_speed.sql
run supabase/migrations/20261222130000_bodyshop_floor_qc_save_fix.sql
run supabase/migrations/20261224110000_bodyshop_floor_board_speed2_DBL_0222.sql
run supabase/migrations/20261224150000_bodyshop_floor_set_floor_DBL_0226.sql
run supabase/migrations/20261224170000_bodyshop_floor_work_limits_DBL_0228.sql
run supabase/migrations/20261224190000_bodyshop_floor_extra_workers_DBL_0230.sql
run supabase/migrations/20261224200000_bodyshop_floor_worker_helper_separate_DBL_0234.sql
run supabase/migrations/20261224210000_bodyshop_admin_bypass_customer_survey_approval_DBL_0235.sql
run supabase/migrations/20261224220000_bodyshop_survey_bypass_hardening_DBL_0236.sql
run supabase/migrations/20261225150000_bodyshop_floor_fitting_before_rubbing_DBL_0238.sql
run supabase/migrations/20261231130000_bodyshop_auto_deliver_fully_paid_DBL_0257.sql
run supabase/migrations/20261231140000_bodyshop_auto_deliver_do_received_DBL_0259.sql
run supabase/migrations/20261231150000_bodyshop_customer_step_updates_DBL_0263.sql
run supabase/migrations/20261231160000_bodyshop_floor_admin_edit_any_time_DBL_0267.sql
run supabase/migrations/20261231170000_bodyshop_admin_send_back_cash_floor_DBL_0268.sql
run supabase/migrations/20261231180000_bodyshop_reinspection_before_invoice_DBL_0269.sql
run supabase/migrations/20261231200000_bodyshop_docs_back_insurance_mandatory_DBL_0275.sql
run supabase/tests/bodyshop_steps/00c_surveyor_pick_stub.sql
run supabase/migrations/20261231310000_bodyshop_card_surveyor_email_DBL_0300.sql
run supabase/tests/bodyshop_steps/00d_claim_intimation_stub.sql
run supabase/migrations/20261231330000_bodyshop_claim_intimation_mail_DBL_0302.sql
run supabase/migrations/20261231340000_bodyshop_policy_type_mandatory_DBL_0303.sql
run supabase/migrations/20261231320000_bodyshop_step6_floor_incharge_owner_DBL_0301.sql
run supabase/migrations/20261231350000_bodyshop_qc_pass_needs_edp_name_DBL_0304.sql
# DBL-0306 fitting helper: after every re-run above (it replaces their floor functions); twice = safe to re-run
run supabase/migrations/20261231360000_bodyshop_floor_fitting_helper_DBL_0306.sql
run supabase/migrations/20261231360000_bodyshop_floor_fitting_helper_DBL_0306.sql
run supabase/migrations/20261231380000_bodyshop_reinspection_photos_DBL_0307.sql
run supabase/migrations/20261231380000_bodyshop_reinspection_photos_DBL_0307.sql
run supabase/tests/bodyshop_steps/00e_dms_import_stub.sql
run supabase/migrations/20261231400000_bodyshop_dms_card_starts_at_do_DBL_0309.sql
run supabase/migrations/20261231400000_bodyshop_dms_card_starts_at_do_DBL_0309.sql
run supabase/tests/bodyshop_steps/00f_tmi_intimation_stub.sql
run supabase/migrations/20261231420000_bodyshop_tmi_intimation_DBL_0311.sql
run supabase/migrations/20261231420000_bodyshop_tmi_intimation_DBL_0311.sql
run supabase/migrations/20261231430000_bodyshop_tmi_ai_reading_DBL_0312.sql
run supabase/migrations/20261231430000_bodyshop_tmi_ai_reading_DBL_0312.sql
run supabase/tests/bodyshop_steps/00g_ai_estimate_stub.sql
run supabase/migrations/20261231570000_bodyshop_ai_estimate_DBL_0328.sql
run supabase/migrations/20261231600000_bodyshop_ai_estimate_total_DBL_0331.sql
run supabase/migrations/20261231610000_bodyshop_ai_estimate_wait_DBL_0332.sql
run supabase/migrations/20261231570000_bodyshop_ai_estimate_DBL_0328.sql
run supabase/migrations/20261231600000_bodyshop_ai_estimate_total_DBL_0331.sql
run supabase/migrations/20261231610000_bodyshop_ai_estimate_wait_DBL_0332.sql
run supabase/migrations/20261232000000_bodyshop_ai_estimate_sa_can_edit_DBL_0365.sql
run supabase/migrations/20261232000000_bodyshop_ai_estimate_sa_can_edit_DBL_0365.sql
psql -d "$DB" -X -q -v ON_ERROR_STOP=1 -f supabase/tests/bodyshop_steps/10_steps.test.sql
psql -d "$DB" -X -q -v ON_ERROR_STOP=1 -f supabase/tests/bodyshop_steps/20_floor.test.sql
psql -d "$DB" -X -q -v ON_ERROR_STOP=1 -f supabase/tests/bodyshop_steps/30_floor_alerts.test.sql
psql -d "$DB" -X -q -v ON_ERROR_STOP=1 -f supabase/tests/bodyshop_steps/40_write_guard_any_order.test.sql
psql -d "$DB" -X -q -v ON_ERROR_STOP=1 -f supabase/tests/bodyshop_steps/50_survey_bypass.test.sql
psql -d "$DB" -X -q -v ON_ERROR_STOP=1 -f supabase/tests/bodyshop_steps/60_floor_job_order.test.sql
psql -d "$DB" -X -q -v ON_ERROR_STOP=1 -f supabase/tests/bodyshop_steps/70_auto_deliver_paid.test.sql
psql -d "$DB" -X -q -v ON_ERROR_STOP=1 -f supabase/tests/bodyshop_steps/71_auto_deliver_do_received.test.sql
psql -d "$DB" -X -q -v ON_ERROR_STOP=1 -f supabase/tests/bodyshop_steps/72_customer_step_messages.test.sql
psql -d "$DB" -X -q -v ON_ERROR_STOP=1 -f supabase/tests/bodyshop_steps/80_floor_admin_edit.test.sql
psql -d "$DB" -X -q -v ON_ERROR_STOP=1 -f supabase/tests/bodyshop_steps/81_admin_send_back.test.sql
psql -d "$DB" -X -q -v ON_ERROR_STOP=1 -f supabase/tests/bodyshop_steps/82_reinspection_before_invoice.test.sql
psql -d "$DB" -X -q -v ON_ERROR_STOP=1 -f supabase/tests/bodyshop_steps/83_docs_back_insurance_mandatory.test.sql
psql -d "$DB" -X -q -v ON_ERROR_STOP=1 -f supabase/tests/bodyshop_steps/84_card_surveyor_email.test.sql
psql -d "$DB" -X -q -v ON_ERROR_STOP=1 -f supabase/tests/bodyshop_steps/85_claim_intimation_mail.test.sql
psql -d "$DB" -X -q -v ON_ERROR_STOP=1 -f supabase/tests/bodyshop_steps/86_policy_type_mandatory.test.sql
psql -d "$DB" -X -q -v ON_ERROR_STOP=1 -f supabase/tests/bodyshop_steps/87_fitting_helper.test.sql
psql -d "$DB" -X -q -v ON_ERROR_STOP=1 -f supabase/tests/bodyshop_steps/88_reinspection_photos.test.sql
psql -d "$DB" -X -q -v ON_ERROR_STOP=1 -f supabase/tests/bodyshop_steps/89_dms_card_starts_at_do.test.sql
psql -d "$DB" -X -q -v ON_ERROR_STOP=1 -f supabase/tests/bodyshop_steps/90_tmi_intimation.test.sql
psql -d "$DB" -X -q -v ON_ERROR_STOP=1 -f supabase/tests/bodyshop_steps/91_ai_estimate.test.sql
# DBL-0330: after test 91, which needs "no PV employee yet"; twice = safe to re-run; its rollback last
run supabase/tests/bodyshop_steps/00h_pv_estimate_employee_stub.sql
run supabase/migrations/20261231590000_ai_os_pv_estimate_employee_DBL_0330.sql
run supabase/migrations/20261231590000_ai_os_pv_estimate_employee_DBL_0330.sql
psql -d "$DB" -X -q -v ON_ERROR_STOP=1 -f supabase/tests/bodyshop_steps/92_pv_estimate_employee.test.sql
# DBL-0336: fixed Consumables line, twice; its rollback gives the text of DBL-0330 back
run supabase/migrations/20261231650000_ai_os_estimate_consumables_refit_DBL_0336.sql
run supabase/migrations/20261231650000_ai_os_estimate_consumables_refit_DBL_0336.sql
psql -d "$DB" -X -q -v ON_ERROR_STOP=1 -f supabase/tests/bodyshop_steps/93_ai_estimate_consumables.test.sql
run supabase/sql_checks/rollback/ai_os_estimate_consumables_refit_rollback_DBL_0336.sql
psql -d "$DB" -X -q -v ON_ERROR_STOP=1 -tA -c "DO \$\$ BEGIN IF (SELECT md5(instructions) FROM public.ai_control_agent_registry WHERE id = 'e7a0c0de-0330-4000-a000-000000000001') <> '0de9aa992aa270d8e04fb532a4519710' THEN RAISE EXCEPTION 'DBL-0336 rollback failed'; END IF; END \$\$"
# DBL-0334 on top of DBL-0336, the order of production: twice, and its rollback keeps DBL-0336. Then DBL-0334 alone and back to DBL-0330
pv_text() { psql -d "$DB" -X -q -At -c "SELECT md5(instructions) FROM public.ai_control_agent_registry WHERE id = 'e7a0c0de-0330-4000-a000-000000000001'"; }
pv_is() { [ "$(pv_text)" = "$1" ] || { echo "PV instructions are not as expected: $(pv_text)"; exit 1; }; }
T=supabase/migrations/20261231630000_ai_os_pv_estimate_tata_labour_DBL_0334.sql
TB=supabase/sql_checks/rollback/ai_os_pv_estimate_tata_labour_rollback_DBL_0334.sql
run supabase/migrations/20261231650000_ai_os_estimate_consumables_refit_DBL_0336.sql
pv_is 1d86f9c3cf9624ae2a00f7d6fc20d3fd
run "$T"; run "$T"; pv_is ead9b51a2d0b26991a5983e5f74fd283
run "$TB"; run "$TB"; pv_is 1d86f9c3cf9624ae2a00f7d6fc20d3fd
run supabase/sql_checks/rollback/ai_os_estimate_consumables_refit_rollback_DBL_0336.sql
run "$T"; pv_is 640d7734ebbdf435dfe5d935b0ac0832
run "$TB"; pv_is 0de9aa992aa270d8e04fb532a4519710
run supabase/sql_checks/rollback/ai_os_pv_estimate_employee_rollback_DBL_0330.sql
psql -d "$DB" -X -q -v ON_ERROR_STOP=1 -c "DO \$\$ BEGIN IF NOT EXISTS (SELECT 1 FROM public.bodyshop_ai_estimate_settings WHERE pv_agent_id IS NULL) OR EXISTS (SELECT 1 FROM public.ai_control_agent_registry WHERE id = 'e7a0c0de-0330-4000-a000-000000000001' AND NOT archived) THEN RAISE EXCEPTION 'rollback DBL-0330 is not complete'; END IF; END \$\$"
# DBL-0383 last: the advisor approves and prints; twice, then its rollback gives the approval functions of before back
SIG="SELECT md5(string_agg(pg_get_functiondef(oid), '' ORDER BY proname)) FROM pg_proc WHERE proname IN ('bodyshop_ai_estimate_can_approve', 'bodyshop_ai_estimate_approve', 'bodyshop_ai_estimate_alert')"
before=$(psql -d "$DB" -X -tA -c "$SIG")
run supabase/tests/bodyshop_steps/00i_estimate_pdf_stub.sql
run supabase/migrations/20261232093000_bodyshop_ai_estimate_advisor_approves_DBL_0383.sql
run supabase/migrations/20261232093000_bodyshop_ai_estimate_advisor_approves_DBL_0383.sql
psql -d "$DB" -X -q -v ON_ERROR_STOP=1 -f supabase/tests/bodyshop_steps/94_ai_estimate_advisor.test.sql
# DBL-0385 on top of it: twice, tested, taken back
run supabase/migrations/20261232095000_bodyshop_ai_estimate_make_again_DBL_0385.sql
run supabase/migrations/20261232095000_bodyshop_ai_estimate_make_again_DBL_0385.sql
run supabase/migrations/20261232160000_bodyshop_ai_estimate_no_short_draft_DBL_0389.sql
psql -d "$DB" -X -q -v ON_ERROR_STOP=1 -f supabase/tests/bodyshop_steps/95_ai_estimate_make_again.test.sql
run supabase/sql_checks/rollback/bodyshop_ai_estimate_no_short_draft_rollback_DBL_0389.sql
run supabase/sql_checks/rollback/bodyshop_ai_estimate_make_again_rollback_DBL_0385.sql
run supabase/sql_checks/rollback/bodyshop_ai_estimate_advisor_approves_rollback_DBL_0383.sql
[ "$before" = "$(psql -d "$DB" -X -tA -c "$SIG")" ] || { echo "DBL-0383 rollback failed"; exit 1; }
# DBL-0392: step 1 with claim details; twice, tested, and its rollback gives the changed functions back
SIG2="SELECT md5(string_agg(pg_get_functiondef(oid), '' ORDER BY proname)) FROM pg_proc WHERE proname IN ('bodyshop_step_item_auto', 'trg_bodyshop_step_sync', 'bodyshop_resolve_operational_stage')"
run supabase/tests/bodyshop_steps/00j_receive_stub.sql
before2=$(psql -d "$DB" -X -tA -c "$SIG2")
run supabase/migrations/20261232190000_bodyshop_receive_with_claim_details_DBL_0392.sql
run supabase/migrations/20261232190000_bodyshop_receive_with_claim_details_DBL_0392.sql
psql -d "$DB" -X -q -v ON_ERROR_STOP=1 -f supabase/tests/bodyshop_steps/96_receive_with_claim_details.test.sql
# DBL-0395 on top of it: twice, tested, and taken back
SIG3="SELECT md5(string_agg(pg_get_functiondef(oid), '' ORDER BY proname)) FROM pg_proc WHERE proname IN ('bodyshop_receive_left', 'bodyshop_receive_save', 'bodyshop_claim_intimation_facts')"
before3=$(psql -d "$DB" -X -tA -c "$SIG3")
run supabase/migrations/20261232200000_bodyshop_receive_shorter_DBL_0395.sql
run supabase/migrations/20261232200000_bodyshop_receive_shorter_DBL_0395.sql
psql -d "$DB" -X -q -v ON_ERROR_STOP=1 -f supabase/tests/bodyshop_steps/97_receive_shorter.test.sql
run supabase/sql_checks/rollback/bodyshop_receive_shorter_rollback_DBL_0395.sql
[ "$before3" = "$(psql -d "$DB" -X -tA -c "$SIG3")" ] || { echo "DBL-0395 rollback failed"; exit 1; }
run supabase/sql_checks/rollback/bodyshop_receive_with_claim_details_rollback_DBL_0392.sql
[ "$before2" = "$(psql -d "$DB" -X -tA -c "$SIG2")" ] || { echo "DBL-0392 rollback failed"; exit 1; }
# DBL-0397: papers upload by who can open the car; twice, tested, taken back
run supabase/tests/bodyshop_steps/00k_storage_stub.sql
run supabase/migrations/20261232220000_bodyshop_papers_upload_all_staff_DBL_0397.sql
run supabase/migrations/20261232220000_bodyshop_papers_upload_all_staff_DBL_0397.sql
psql -d "$DB" -X -q -v ON_ERROR_STOP=1 -f supabase/tests/bodyshop_steps/98_papers_upload_all_staff.test.sql
run supabase/sql_checks/rollback/bodyshop_papers_upload_rollback_DBL_0397.sql
[ "$(psql -d "$DB" -X -tA -c "SELECT count(*) FROM pg_policies WHERE policyname LIKE '%car papers%' OR policyname LIKE 'bodyshop_repair_card_documents_car_%'")" = 0 ] || { echo "DBL-0397 rollback failed"; exit 1; }
