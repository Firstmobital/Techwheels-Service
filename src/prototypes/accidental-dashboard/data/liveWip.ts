import type { Visit } from '../types'

/** Live WIP = Vehicle Receiving (1) through Billing (15) — same stage-queue band as Bodyshop Repair tracker. */
export const LIVE_WIP_STAGE_MIN = 1
export const LIVE_WIP_STAGE_MAX = 15

export function isLiveWipOperationalStage(operationalStage: number): boolean {
  return operationalStage >= LIVE_WIP_STAGE_MIN && operationalStage <= LIVE_WIP_STAGE_MAX
}

export function isLiveWipByQueueStage(overallStatus: string | null | undefined, operationalStage: number): boolean {
  if (String(overallStatus ?? '').toLowerCase() !== 'active') return false
  return isLiveWipOperationalStage(operationalStage)
}

export function isLiveWipVisit(v: Visit): boolean {
  return v.liveWip
}