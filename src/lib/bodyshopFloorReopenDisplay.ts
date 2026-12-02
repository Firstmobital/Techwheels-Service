export type BodyshopFloorReopenMeta = {
  reopenCount: number
  lastReopenReason: string | null
  supervisorRemark: string | null
}

export function readBodyshopFloorReopenMeta(
  row: Record<string, unknown> | null | undefined,
): BodyshopFloorReopenMeta {
  const reopenCount = Number(row?.bs_floor_reopen_count ?? 0)
  const lastReopenReason = String(row?.bs_floor_last_reopen_reason ?? '').trim() || null
  const supervisorRemark = String(row?.supervisor_remark ?? '').trim() || null
  return {
    reopenCount: Number.isFinite(reopenCount) && reopenCount > 0 ? reopenCount : 0,
    lastReopenReason,
    supervisorRemark,
  }
}

/** Text shown in list Remarks column (prefers full supervisor remark trail). */
export function bodyshopFloorRemarksListText(meta: BodyshopFloorReopenMeta): string {
  if (meta.supervisorRemark) return meta.supervisorRemark
  if (meta.lastReopenReason) return meta.lastReopenReason
  return '—'
}

export function isBodyshopFloorReopenedActive(
  meta: BodyshopFloorReopenMeta,
  floorCompleted: boolean,
): boolean {
  return meta.reopenCount > 0 && !floorCompleted
}