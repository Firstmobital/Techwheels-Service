import type { DateRange } from '../../components/DateRangeFilter'

export const WORKFLOW_STAGES = [
  'Vehicle Receiving',
  'Receiving Photos',
  'Job Card',
  'Customer Group',
  'Documentation',
  'Estimation',
  'Estimation Approval',
  'Claim Intimation',
  'Survey',
  'Parts Status',
  'Floor Assignment',
  'Additional Approval',
  'Quality Check',
  'Re-Inspection',
  'Billing',
  'DO Status',
  'Delivery',
  'Payment',
] as const

export type WorkflowStage = (typeof WORKFLOW_STAGES)[number]

export const FLOOR_LANES = [
  'Mechanical Work',
  'Denting Work',
  'Painting Work',
  'Fitting Work',
  'Rubbing Work',
  'Quality Control',
  'Re-inspection Work',
  'Store Clearance',
  'Billing Process',
] as const

export type FloorLane = (typeof FLOOR_LANES)[number]

export const MANAGEMENT_PROCESSES = [
  'Inflow',
  'Estimate',
  'Intimation',
  'Survey',
  'Floor Assignment',
  'Billing',
  'Delivery Order',
  'Customer Payment',
  'Delivery',
  'Insurance Payment',
] as const

export type ManagementProcess = (typeof MANAGEMENT_PROCESSES)[number]

export type WorkshopId = string
export type VisitKind = 'insurance' | 'cash'
export type ActivityStatus = 'active' | 'waiting' | 'completed' | 'reopened'
/** Bodyshop physical floors only (matches `bodyshop_floor` Floor 2 / Floor 3). */
export type FloorZone = 'Second Floor' | 'Third Floor'
export const BODYSHOP_EXEC_WIP_FLOOR_ZONES: FloorZone[] = ['Second Floor', 'Third Floor']
export type WipScope = 'physical' | 'all-open'

export interface FloorActivityEpisode {
  id: string
  visitId: string
  lane: FloorLane
  status: ActivityStatus
  assignedTo: string
  startAt: string
  endAt?: string
  targetHours: number
  holdReason?: string
  nextAction?: string
  expectedCompletion?: string
}

export interface Visit {
  visitId: string
  regNumber: string
  model: string
  jobCard: string
  workshop: WorkshopId
  floor: string
  advisor: string
  insurer?: string
  kind: VisitKind
  currentStage: WorkflowStage
  operationalStageNo: number
  overallStatus: 'active' | 'delivered' | 'cancelled' | string
  receivedAt: string
  committedDelivery?: string
  physicalPresent: boolean
  /** Operational stage 1–15 (tracker WIP band). */
  liveWip: boolean
  deliveredAt?: string
  claimNumber?: string
  invoiceNumber?: string
  /** Executive donut / stage-wise WIP uses one primary lane per physical visit */
  primaryActivity?: FloorLane
  floorZone?: FloorZone
}

export interface DrillListRow {
  visitId: string
  regNumber: string
  model: string
  jobCard: string
  workshop: string
  floor: string
  advisor: string
  insurerOrCash: string
  assignedTo?: string
  /** Workshop intake (received_at), default vehicle-list drills. */
  intakeAt?: string
  /** Calendar days in the current workflow stage (Live WIP list). */
  stageAgeDays?: number
  /** When the vehicle entered its current stage (formatted IST). */
  stageSinceAt?: string
  currentStageLabel?: string
  /** True when model/registry indicates an EV — reg no shown in green. */
  isEv?: boolean
  activityStart?: string
  timeInActivityHrs?: number
  workshopAgeHrs?: number
  targetHrs?: number
  overdueHrs?: number
  holdReason?: string
  nextAction?: string
  expectedCompletion?: string
  tatResult?: 'within' | 'beyond'
  amountInr?: number
  committedDelivery?: string
}

export interface DrillDownPayload {
  title: string
  subtitle: string
  unitLabel: string
  rows: DrillListRow[]
  calculation?: {
    formula: string
    numerator: number
    denominator: number
  }
  emptyExplanation?: string
  columnSet?: 'default' | 'denting' | 'financial' | 'floor'
  wipScope?: WipScope
}

export type DashboardStatusFilter = 'all' | 'active' | 'delivered' | 'cancelled'

export interface DashboardFilters {
  /** Same period control as Bodyshop Repair / Tracker (`DateRangeFilter`). */
  dateRange: DateRange
  /** Cutoff day for TAT / “today” KPIs — kept in sync with `dateRange.to`. */
  reportingDate: string
  /** Branch / workshop (`all` = every branch). */
  branch: string
  insurer: string
  advisor: string
  search: string
  status: DashboardStatusFilter
}