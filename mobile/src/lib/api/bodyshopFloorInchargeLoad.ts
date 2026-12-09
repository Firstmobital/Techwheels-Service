import { filterLatestBodyshopFloorStageCards } from '../bodyshopFloorLive'
import { normalizeBodyshopPhysicalFloor } from '../bodyshopFloorInchargeScope'
import type { BodyshopRepairCardListRow } from './bodyshopFloorList'
import { fetchBodyshopFloorStageRepairCardRows } from './bodyshopFloorWorkVehicles'

function matchesBodyshopFloor(
  rowFloor: string | null | undefined,
  filterFloor: string | null | undefined,
): boolean {
  if (!filterFloor) return true
  const want = normalizeBodyshopPhysicalFloor(filterFloor) ?? String(filterFloor).trim()
  const car = normalizeBodyshopPhysicalFloor(rowFloor) ?? String(rowFloor ?? '').trim()
  return car === want
}

/** Web-aligned on-floor list without walking thousands of historical repair cards. */
export async function fetchBodyshopFloorInchargeRepairCards(options: {
  bodyshopFloor?: string | null
}): Promise<BodyshopRepairCardListRow[]> {
  const rows = await fetchBodyshopFloorStageRepairCardRows()
  const onFloor = filterLatestBodyshopFloorStageCards(rows)
  const floorFilter = (options.bodyshopFloor ?? '').trim() || null
  return onFloor
    .filter((row) => matchesBodyshopFloor(row.bodyshop_floor, floorFilter))
    .map((row) => row as BodyshopRepairCardListRow)
}