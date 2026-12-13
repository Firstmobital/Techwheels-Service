import { supabase } from '../supabase'
import {
  floorJobOrderFromRubbingStep,
  getFloorJobOrder,
  setFloorJobOrder,
  type FloorJobOrder,
} from '../bodyshopFloorWork/pipeline'

let pending: Promise<FloorJobOrder> | null = null
let known = false

/**
 * Ask the database which floor job order is live (classic, or v2 once migration 20261220100000
 * is applied) and use it for every pipeline check on this device. Asked once per session; if the
 * question fails, the current order stays and it is asked again next time.
 */
export function ensureFloorJobOrder(): Promise<FloorJobOrder> {
  if (known) return Promise.resolve(getFloorJobOrder())
  if (!pending) {
    pending = (async () => {
      try {
        const { data, error } = await supabase.rpc('bodyshop_floor_role_pipeline_step', { p_role: 'RUBBING' })
        if (!error) {
          setFloorJobOrder(floorJobOrderFromRubbingStep(data))
          known = true
        }
      } catch {
        // keep the current order
      } finally {
        pending = null
      }
      return getFloorJobOrder()
    })()
  }
  return pending
}
