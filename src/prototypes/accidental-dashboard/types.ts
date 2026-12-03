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
  'Repair WIP',
  'Billing',
  'Delivery Order',
  'Customer Payment',
  'Delivery',
  'Insurance Payment',
] as const

export type ManagementProcess = (typeof MANAGEMENT_PROCESSES)[number]

export type WorkshopId = 'Sitapura' | 'Ajmer Road'
export type VisitKind = 'insurance' | 'cash'
export type ActivityStatus = 'active' | 'waiting' | 'completed' | 'reopened'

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
  receivedAt: string
  committedDelivery?: string
  physicalPresent: boolean
  deliveredAt?: string
  claimNumber?: string
  invoiceNumber?: string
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
}

export interface DashboardFilters {
  reportingDate: string
  period: 'today' | 'mtd' | 'ytd' | 'custom'
  workshop: 'ALL' | WorkshopId
  insurer: string
  advisor: string
  search: string
}