# FSB service_date reporting — production reconciliation (2026-12-12)

**Rule:** WARRANTY-001 management confirmation — FSB dashboard reporting period = `service_date` only (see plan § FSB reporting-period business rule).  
**Database:** `techwheels-services` (`jmdndcphkmaljhwgzqxq`).  
**Parser:** `resolveWarrantyReportDateYmd({ serviceDate })` / SQL `to_date(substring(service_date …), 'DD/MM/YYYY')` on date prefix.

## Source totals

| Metric | Count |
|--------|------:|
| `warranty_fsb_data` rows | 16,887 |
| Missing `service_date` | 2 |
| Invalid `service_date` (non-empty, unparsable) | 0 |

## Reporting period 2026-12-01 … 2026-12-12 (Reports “this-month” on 2026-12-12)

| Metric | Count |
|--------|------:|
| Raw rows with parsable `service_date` in range | **556** |
| **Dashboard rollup (unique `sr` per branch+portal)** | **401** |
| Duplicate SR rows in range (556 − 401) | 155 |

> Prior audit “556” used row counts and/or invoice+service overview logic. **Authoritative dashboard count after TR-045 = 401 unique SR claims** for this period (ALL branches).

### Branch (service_date in range)

| Branch | Portal | Raw rows | Unique SR |
|--------|--------|---------:|----------:|
| Sitapura | PV | 556 | 401 |
| Sitapura | EV | 0 | 0 |
| Ajmer Road | PV | 0 | 0 |

## Month-wise 2026 (service_date only)

| Month | Raw rows | Unique SR claims |
|-------|---------:|-----------------:|
| 2026-01 | 670 | 367 |
| 2026-02 | 1,279 | 694 |
| 2026-03 | 1,366 | 743 |
| 2026-04 | 1,595 | 855 |
| 2026-05 | 2,127 | 1,068 |
| 2026-06 | 1,929 | 1,092 |
| 2026-07 | 1,575 | 1,158 |
| 2026-08 | 1,410 | 769 |
| 2026-09 | 1,560 | 878 |
| 2026-10 | 1,682 | 1,238 |
| 2026-11 | 1,136 | 928 |
| 2026-12 | 556 | 401 |

## Verification commands

```bash
npm run test:warranty-fsb-reporting
npm run build
```

SQL executed via Supabase MCP `execute_sql` on 2026-12-12 (queries in implementation PR / agent transcript).