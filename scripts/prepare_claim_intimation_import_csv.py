#!/usr/bin/env python3
"""Shrink VISOF Claim Detail Report CSV for bodyshop_claim_intimation_import_rows import.

Match/backfill uses job_card_no only (one JC → one claim). vehicle_registration_no is optional audit;
one registration may appear on many job cards in VISOF.
"""

from __future__ import annotations

import argparse
import csv
from pathlib import Path


def clean(value: str | None) -> str:
    return (value or "").strip().strip("`").strip()


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("source_csv", type=Path)
    p.add_argument("--batch-label", default="")
    p.add_argument("--out", type=Path, default=Path("claim-intimation-import.csv"))
    args = p.parse_args()

    with args.source_csv.open(newline="", encoding="utf-8-sig") as f:
        rows = list(csv.DictReader(f))

    fieldnames = [
        "batch_label",
        "job_card_no",
        "ic_claim_number",
        "vehicle_registration_no",
        "insurance_company",
        "allow_overwrite",
    ]
    out_rows = []
    for r in rows:
        out_rows.append(
            {
                "batch_label": args.batch_label,
                "job_card_no": clean(r.get("JOB_CARD_NUMBER")),
                "ic_claim_number": clean(r.get("IC_CLAIM_NUMBER")),
                "vehicle_registration_no": clean(r.get("VEHICLE_REGISTRATION_NO")),
                "insurance_company": clean(r.get("INSURANCE_COMPANY")),
                "allow_overwrite": "false",
            }
        )

    args.out.parent.mkdir(parents=True, exist_ok=True)
    with args.out.open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=fieldnames)
        w.writeheader()
        w.writerows(out_rows)

    print(f"Wrote {len(out_rows)} rows to {args.out}")


if __name__ == "__main__":
    main()