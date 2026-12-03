/** Headline KPIs aligned to reference screenshot (derived drill-downs use sample records). */
export const EXEC_KPI = {
  inflowToday: 8,
  mtdInflow: 85,
  liveWip: 34,
  deliveryToday: 6,
  mtdDelivery: 72,
  mtdBillingInr: 2_750_000,
  billingTargetInr: 3_000_000,
  customerOsInr: 340_000,
  insuranceOsInr: 1_900_000,
} as const

export const BILLING_ACHIEVEMENT_PCT = 91.7

export const PROCESS_CHEVRON: { key: string; label: string; count: number; unit: string }[] = [
  { key: 'Inflow', label: 'Inflow', count: 8, unit: 'today received' },
  { key: 'Estimate', label: 'Estimate', count: 6, unit: 'pending cases' },
  { key: 'Intimation', label: 'Intimation', count: 5, unit: 'pending claims' },
  { key: 'Survey', label: 'Survey', count: 5, unit: 'pending surveys' },
  { key: 'Repair WIP', label: 'Repair (WIP)', count: 34, unit: 'vehicles on floor' },
  { key: 'Billing', label: 'Billing', count: 4, unit: 'pending bills' },
  { key: 'Delivery Order', label: 'DO', count: 7, unit: 'pending DO' },
  { key: 'Customer Payment', label: 'Cust. Payment', count: 6, unit: 'collections due' },
  { key: 'Delivery', label: 'Delivery', count: 3, unit: 'ready / pending' },
  { key: 'Insurance Payment', label: 'Ins. Payment', count: 12, unit: 'unsettled claims' },
]

export const SUMMARY_CARDS = {
  billing: { completedMtd: 68, pending: 4, valueMtd: '₹27.50 L', avgTat: '18 h' },
  do: { receivedMtd: 62, pending: 7, amountPending: '₹9.8 L', avgTat: '36 h' },
  customerPay: { receivedMtd: '₹12.4 L', pendingAmt: '₹3.40 L', cases: 6, avgTat: '4 d' },
  delivery: { deliveredMtd: 72, pending: 3, onTime: '88%', avgTat: '52 h' },
  insurance: { receivedMtd: '₹8.1 L', pendingAmt: '₹19.0 L', claims: 12, avgTat: '28 d' },
} as const

export const INSURANCE_AGEING_BUCKETS = [
  { bucket: '0-15', amount: 4_20_000, color: '#6ee7a8' },
  { bucket: '16-30', amount: 5_80_000, color: '#5b8def' },
  { bucket: '31-60', amount: 4_90_000, color: '#e07a2f' },
  { bucket: '61-90', amount: 3_10_000, color: '#c45c94' },
  { bucket: '90+', amount: 6_00_000, color: '#dc2626' },
] as const

export const EXCEPTIONS = [
  { label: 'Denting overdue', count: 3 },
  { label: 'Survey overdue', count: 2 },
  { label: 'DO overdue', count: 2 },
  { label: 'Insurance short payment', count: 1 },
] as const

export function formatLakh(inr: number): string {
  return `₹${(inr / 100_000).toFixed(2)} L`
}

export function formatInrCompact(inr: number): string {
  if (inr >= 100_000) return formatLakh(inr)
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 }).format(inr)
}