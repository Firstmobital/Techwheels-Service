/**
 * Pipeline chips — must match `STAGE_GROUPS` in `src/lib/api/bodyshopRepair.ts` (web tracker).
 * BODYSHOP-QUEUE-001: SA Intake = 1,2,3,4,5,6,8; EDP = 7; Survey = 9; etc.
 */
export const BODYSHOP_PIPELINE_GROUPS: {
  label: string
  stages: number[]
  color: string
  bg: string
}[] = [
  { label: 'SA Intake', stages: [1, 2, 3, 4, 5, 6, 8], color: '#2f63cf', bg: '#e9f0fd' },
  { label: 'EDP', stages: [7], color: '#5b52c9', bg: '#ebe9fa' },
  { label: 'Survey', stages: [9], color: '#8f45c4', bg: '#f3e8fb' },
  { label: 'Floor', stages: [10, 11, 12], color: '#7048cf', bg: '#efeafb' },
  { label: 'QC', stages: [13], color: '#c9751b', bg: '#fbefdd' },
  { label: 'RI', stages: [14], color: '#0f766e', bg: '#e6f7f4' },
  { label: 'Billing', stages: [15, 16], color: '#1c8f63', bg: '#e4f4ec' },
  { label: 'Delivery', stages: [17, 18], color: '#41617f', bg: '#e9eef3' },
]

export function getPipelineGroupForStage(stage: number) {
  return (
    BODYSHOP_PIPELINE_GROUPS.find((g) => g.stages.includes(stage))
    ?? BODYSHOP_PIPELINE_GROUPS[0]
  )
}

/** Same rule as web `isCardInStageQueue`: active card whose workflow stage is in the group. */
export function cardMatchesPipelineGroup(
  card: { overall_status?: string | null },
  workflowStage: number,
  groupStages: number[],
): boolean {
  if (String(card.overall_status ?? '') !== 'active') return false
  return groupStages.includes(workflowStage)
}