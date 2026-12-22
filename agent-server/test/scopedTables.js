// The scoped-queue and booking-run engine ships dormant here: no table is on its
// allow-lists. Its regression tests are kept from the sales CRM, so this helper
// puts that CRM's tables on the lists for the test process only.
import { CORRECTION_TABLES, DEFAULT_SCOPE_TABLES, READONLY_SCOPE_TABLES } from "../src/tools/dataScope.js";

DEFAULT_SCOPE_TABLES.push("booking_temp");
READONLY_SCOPE_TABLES.push("booking");
CORRECTION_TABLES.push("booking_temp", "booking");
