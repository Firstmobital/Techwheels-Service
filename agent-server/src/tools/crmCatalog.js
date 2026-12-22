// What agents may read from the CRM, per module. The execution server uses the
// service role, so this catalog IS the access boundary for crm_query:
//   columns       readable by every agent with the module
//   contact       readable only with access.include_contact_details (names,
//                 phones, addresses, registration numbers, free-text remarks).
//                 Document URLs, bank and policy numbers and credentials are
//                 never listed at all.
//   branchColumn  the table's own branch-name column, or
//   branchVia     { relation, column, fk? }: scoped through an embedded parent
//                 (PostgREST `relation!fk!inner(column)`).
//   branchless    not branch-specific: only all-branch agents may read it.
//   dateColumn    used by date_from / date_to and the default ordering.
//   key           column counted by mode "count" (default "id").
// Keep the module keys in sync with CRM_MODULES in src/lib/aiOs/constants.js.
// Not listed on purpose: payroll, employee bank details, cash book, BUSY and the
// warranty sheets (raw JSON rows, so columns cannot be allow-listed).

const viaBooking = { relation: "service_bookings", column: "branch", fk: "service_booking_followups_booking_id_fkey" };
const viaCard = (fk) => ({ relation: "bodyshop_repair_cards", column: "branch", fk });
const viaReception = (fk) => ({ relation: "service_reception_entries", column: "branch", fk });

const JOB_CARD = {
  columns: ["id", "job_card_number", "status", "branch", "job_card_channel", "sr_type", "sr_assigned_to", "supervisor", "payment_type", "insurance_company_name", "parent_product_line", "product_line", "kms", "open_for_days", "parts_entry_complete", "jobs_entry_complete", "invoiced", "delay_reason", "action_on_delay_reason", "final_labour_amount", "final_spares_amount", "total_order_value", "total_invoice_amount", "created_date_time", "completed_date_time", "closed_date_time", "effective_final_delivery_estimate_date", "vehicle_delivery_date"],
  contact: ["first_name", "last_name", "account_phone_number", "contact_phones", "vehicle_registration_number", "chassis_number"],
  branchColumn: "branch",
  dateColumn: "created_date_time",
};

export const CRM_CATALOG = {
  job_cards: {
    open_job_cards: JOB_CARD,
    closed_but_not_invoiced: JOB_CARD,
    job_card_closed_data: {
      columns: ["id", "job_card_number", "branch", "portal", "sr_type", "sr_assigned_to", "employee_code", "parent_product_line", "product_line", "kms_run", "final_labour_amount", "final_spares_amount", "lubs_revenue", "total_invoice_amount", "created_date_time", "closed_date_time", "invoice_date"],
      contact: ["first_name", "last_name", "account_phone_number", "vehicle_registration_number", "chassis_number"],
      branchColumn: "branch",
      dateColumn: "closed_date_time",
    },
    service_reception_entries: {
      columns: ["id", "jc_number", "branch", "portal", "model", "service_type", "sa_employee_code", "sa_display_name", "source", "km_reading", "is_revisit", "prior_reception_entry_id", "suggested_technician_code", "has_updation_available", "updation_code", "expected_invoice_amount", "gate_pass_issued", "estimate_uploaded_at", "invoice_done_at", "created_at", "updated_at"],
      contact: ["reg_number", "owner_name", "owner_phone", "remark"],
      branchColumn: "branch",
      dateColumn: "created_at",
    },
  },
  service_bookings: {
    service_bookings: {
      columns: ["id", "booking_source", "booking_date", "booking_time", "appointment_date", "rescheduled_date", "model", "variant", "fuel_type", "km_reading", "service_type", "pickup_required", "drop_required", "branch", "assigned_sa", "assigned_sa_name", "status", "status_reason", "call_attempt", "call_outcome", "jc_number", "converted_at", "cre_name", "created_at", "updated_at"],
      contact: ["reg_number", "customer_name", "customer_phone", "alt_phone", "pickup_address", "complaint_description", "special_requests", "call_notes"],
      branchColumn: "branch",
      dateColumn: "booking_date",
    },
    service_booking_followups: {
      columns: ["id", "booking_id", "follow_up_date", "channel", "outcome", "next_follow_up", "done_by", "created_at"],
      contact: ["note"],
      branchVia: viaBooking,
      dateColumn: "follow_up_date",
    },
  },
  bodyshop: {
    bodyshop_repair_cards: {
      columns: ["id", "job_card_no", "branch", "customer_type", "payment_type", "sa_employee_code", "sa_name", "step", "step_status", "step_started_at", "step_due_at", "current_stage", "current_stage_name", "overall_status", "survey_status", "survey_date", "insurance_company", "insurance_type", "floor_status", "hold_reason_code", "hold_started_at", "qc_status", "qc_defect_type", "parts_entry_status", "damage_severity", "panel_count", "estimated_amount", "insurance_approved_amount", "billed_amount", "do_status", "do_amount", "customer_diff_amount", "payment_status", "delivery_status", "promised_delivery_at", "received_at", "delivered_at", "created_at", "updated_at"],
      contact: ["reg_number", "customer_name", "customer_phone", "hold_note"],
      branchColumn: "branch",
      dateColumn: "created_at",
    },
    bodyshop_settlements: {
      columns: ["id", "repair_card_id", "job_card_no", "invoice_number", "invoice_date", "invoice_amount", "do_amount", "do_status", "do_released_amount", "insurance_due_amount", "customer_diff_amount", "customer_posted_amount", "customer_remaining_amount", "outstanding_amount", "do_payment_status", "customer_payment_status", "derived_payment_status", "needs_accounts_review", "created_at", "updated_at"],
      contact: ["invoice_account", "do_recovery_remark"],
      branchVia: viaCard("bodyshop_settlements_repair_card_id_fkey"),
      dateColumn: "invoice_date",
    },
    bodyshop_step_moves: {
      columns: ["id", "repair_card_id", "from_step", "to_step", "direction", "source", "created_at"],
      contact: ["reason"],
      branchVia: viaCard("bodyshop_step_moves_repair_card_id_fkey"),
      dateColumn: "created_at",
    },
  },
  parts: {
    service_parts_stock_snapshot_data: {
      columns: ["id", "part_number", "part_description", "snapshot_date", "on_hand_quantity", "weighted_avg_cost", "inventory_value", "total_price_value", "branch", "portal", "last_issue_date", "last_received_date", "availability_status", "status", "inventory_location"],
      contact: [],
      branchColumn: "branch",
      dateColumn: "snapshot_date",
    },
    service_parts_order_data: {
      columns: ["id", "part_number", "part_description", "order_date", "expected_date", "ordered_quantity", "received_quantity", "backorder_quantity", "intransit_qty", "status", "order_status", "spares_order_type", "sap_order_number", "crm_order_number", "challan_date", "invoice_date", "invoice_qty", "eta_1", "eta_2", "eta_3", "branch", "portal"],
      contact: [],
      branchColumn: "branch",
      dateColumn: "order_date",
    },
    service_parts_consumption_data: {
      columns: ["id", "part_number", "part_description", "transaction_date", "quantity_consumed", "otc_quantity", "ws_quantity", "total_consumption", "unit_cost", "total_cost", "fiscal_year", "fiscal_month", "branch", "portal"],
      contact: [],
      branchColumn: "branch",
      dateColumn: "transaction_date",
    },
    parts_requests: {
      columns: ["id", "branch", "entry_date", "advisor_employee_code", "advisor_name", "job_card_number", "vehicle_model", "vehicle_type", "parts_required", "parts_description", "parts_number", "parts_qty_required", "parts_qty", "parts_order_number", "parts_order_date", "parts_status", "matched_order_status_label", "ggn_stock_status", "status_updated_at", "received_at", "done_at", "created_at"],
      contact: ["registration_number", "customer_name", "customer_mobile", "advisor_remarks", "spm_remarks", "customer_update"],
      branchColumn: "branch",
      dateColumn: "entry_date",
    },
    back_order_vor_data: {
      columns: ["id", "part_number", "part_description", "bo_quantity", "created_at"],
      contact: [],
      branchless: true,
      dateColumn: "created_at",
    },
  },
  complaints: {
    complaint_tickets: {
      columns: ["id", "ticket_number", "reception_entry_id", "jc_number", "model", "service_type", "branch", "category", "priority", "severity_self", "status", "sa_employee_code", "is_escalated", "escalated_at", "response_due_at", "resolution_due_at", "first_response_at", "resolved_at", "closed_at", "reopened_at", "response_breached", "resolution_breached", "csat_rating", "channel", "created_at", "updated_at"],
      contact: ["reg_number", "customer_name", "customer_phone", "title", "description", "escalation_reason", "csat_comment"],
      branchColumn: "branch",
      dateColumn: "created_at",
    },
    complaint_activity: {
      columns: ["id", "complaint_id", "event_type", "from_value", "to_value", "actor_type", "created_at"],
      contact: ["actor_name", "note"],
      branchVia: { relation: "complaint_tickets", column: "branch", fk: "complaint_activity_complaint_id_fkey" },
      dateColumn: "created_at",
    },
  },
  insurance_renewal: {
    insurance_renewal_campaigns: {
      columns: ["id", "campaign_name", "window_days", "date_from", "date_to", "status", "total_leads", "pending_count", "in_progress_count", "callback_later_count", "out_of_window_count", "completed_count", "renewed_count", "quote_needed_count", "quote_sent_count", "policy_requested_count", "policy_done_count", "roi_target_premium", "created_at", "updated_at"],
      contact: [],
      branchless: true,
      dateColumn: "created_at",
    },
    insurance_renewal_assignments: {
      columns: ["id", "campaign_id", "customer_id", "assigned_to", "assigned_to_name", "status", "callback_date", "called_at", "call_count", "no_answer_count", "retry_after", "whatsapp_sent", "whatsapp_status", "quoted_premium", "renewal_company", "assigned_at", "updated_at"],
      contact: ["call_notes"],
      branchless: true,
      dateColumn: "assigned_at",
    },
  },
  telecalling: {
    telecall_assignments: {
      columns: ["id", "campaign_id", "customer_id", "assigned_to", "status", "booking_date", "callback_date", "called_at", "call_count", "no_answer_count", "whatsapp_sent", "whatsapp_status", "priority_score", "customer_segment", "service_booking_id", "retry_after", "assigned_at", "updated_at"],
      contact: ["call_notes"],
      branchless: true,
      dateColumn: "assigned_at",
    },
  },
  feedback: {
    post_service_feedback_messages: {
      columns: ["id", "job_card_number", "closed_date", "scheduled_for_date", "sent_at", "status", "failure_reason", "rating", "rating_scale", "cre_rating", "effective_rating", "cre_status", "responded_at", "review_link_sent", "next_follow_up_date", "latest_call_outcome", "resolved_at", "resolved_by_name", "created_at"],
      contact: ["customer_name", "mobile_number", "vehicle_registration_number", "feedback_text"],
      branchless: true,
      dateColumn: "closed_date",
    },
  },
  accounts: {
    accounts_mechanical_invoices: {
      columns: ["id", "reception_entry_id", "jc_number", "invoice_number", "invoice_date", "billed_amount", "amount_received", "round_off_amount", "payment_status", "desk_status", "desk_status_at", "keep_on_credit", "keep_on_credit_approved_at", "no_charge_reason", "captured_at", "updated_at"],
      contact: ["payment_notes", "keep_on_credit_reason"],
      branchVia: viaReception("accounts_mechanical_invoices_reception_entry_id_fkey"),
      dateColumn: "invoice_date",
    },
    accounts_credit_requests: {
      columns: ["id", "reception_entry_id", "mechanical_invoice_id", "customer_id", "customer_type", "amount", "reason_code", "expected_date", "status", "needs_senior", "requested_by_name", "requested_at", "decided_by_name", "decided_at", "closed_at", "closed_reason", "revoked_at"],
      contact: ["note", "decision_note", "revoke_reason"],
      branchVia: viaReception("accounts_credit_requests_reception_entry_id_fkey"),
      dateColumn: "requested_at",
    },
    psf_revenue_dms: {
      columns: ["id", "branch", "portal", "invoice_number", "invoice_date", "invoice_type", "invoice_status", "job_card_number", "sr_type", "sr_assigned_to", "employee_code", "final_labour_amount", "final_spares_amount", "total_invoice_amount", "discounts_labour", "discounts_parts", "mode_of_payment", "cancellation_reason", "invoice_cancellation_date"],
      contact: ["account", "first_name", "last_name", "account_phone_number", "vehicle_registration_number", "chassis_number"],
      branchColumn: "branch",
      dateColumn: "invoice_date",
    },
  },
  drivers: {
    driver_trips: {
      columns: ["id", "trip_type", "status", "booking_id", "reception_entry_id", "model", "branch", "scheduled_at", "driver_employee_code", "driver_name", "odometer_start", "odometer_end", "cancel_reason", "assigned_at", "accepted_at", "started_at", "reached_at", "picked_at", "completed_at", "cancelled_at", "created_at"],
      contact: ["reg_number", "customer_name", "customer_phone", "address", "remarks"],
      branchColumn: "branch",
      dateColumn: "scheduled_at",
    },
  },
  staff_tasks: {
    staff_tasks: {
      columns: ["id", "task_no", "branch", "department", "title", "priority", "status", "hold_reason", "assigned_to_employee_code", "assigned_to_name", "assigned_by_name", "due_at", "started_at", "done_at", "closed_at", "linked_job_card_no", "require_proof", "source_type", "created_at", "updated_at"],
      contact: ["description", "linked_reg_number"],
      branchColumn: "branch",
      dateColumn: "created_at",
    },
  },
};
