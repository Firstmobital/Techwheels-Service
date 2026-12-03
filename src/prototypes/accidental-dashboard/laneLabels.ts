import type { FloorLane } from './types'
import { FLOOR_LANES } from './types'

/** Stage-wise WIP panel labels (spec section 5C). */
export const EXEC_LANE_LABELS: Record<FloorLane, string> = {
  'Mechanical Work': 'Mechanical Work',
  'Denting Work': 'Denting Work',
  'Painting Work': 'Painting Work',
  'Fitting Work': 'Fitting Work',
  'Rubbing Work': 'Rubbing Work',
  'Quality Control': 'QC Work',
  'Re-inspection Work': 'Re-inspection Work',
  'Store Clearance': 'Clear from Store',
  'Billing Process': 'Billing Process',
}

export const LANE_COLORS: Record<FloorLane, string> = {
  'Mechanical Work': '#5b8def',
  'Denting Work': '#e07a2f',
  'Painting Work': '#7c5cbf',
  'Fitting Work': '#2fad8a',
  'Rubbing Work': '#d4a72c',
  'Quality Control': '#3d8f6e',
  'Re-inspection Work': '#c45c94',
  'Store Clearance': '#6b7c93',
  'Billing Process': '#4a6fa5',
}

export const EXEC_LANE_ORDER: FloorLane[] = [...FLOOR_LANES]

/** Stage-wise WIP panel — floor-assignment lanes only (no Parts / “Clear from Store”). */
export const EXEC_WIP_STAGE_LANE_ORDER: FloorLane[] = FLOOR_LANES.filter((lane) => lane !== 'Store Clearance')

export const STAGE_WISE_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'] as const

/** Donut legend — short labels like reference artwork */
export const DONUT_LEGEND_LABELS: Record<FloorLane, string> = {
  'Mechanical Work': 'Mechanical',
  'Denting Work': 'Denting',
  'Painting Work': 'Painting',
  'Fitting Work': 'Fitting',
  'Rubbing Work': 'Rubbing',
  'Quality Control': 'QC',
  'Re-inspection Work': 'Re-Insp',
  'Store Clearance': 'Store',
  'Billing Process': 'Billing',
}

export const STAGE_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I'] as const