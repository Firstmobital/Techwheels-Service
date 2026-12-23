/** In-memory customer portal API cache (visit context, repair card RPCs). */
export const CUSTOMER_PORTAL_CACHE_TTL_MS = 45_000

/** Background visit/repair-card sync (home, advisor flags) — not full document list reload. */
export const CUSTOMER_VISIT_BACKGROUND_POLL_MS = 45_000

/** Full documents screen reload (list + files) — keep slow to avoid UI reset. */
export const CUSTOMER_DOCUMENTS_FULL_REFRESH_MS = 180_000

/** Open estimate screen. Was 4 s, which made one open phone a constant load on the database. */
export const CUSTOMER_ESTIMATE_POLL_MS = 20_000
