/** Values and labels match reference dashboard artwork (Dec 2026). */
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

export const KPI_TRENDS = {
  inflowToday: '▲ 14% vs last day',
  mtdInflow: '▲ 7% vs MTD LY',
  mtdDelivery: '▲ 10% vs MTD LY',
  mtdBilling: `▲ ${BILLING_ACHIEVEMENT_PCT}% of ₹30.00 L goal`,
} as const

export const PROCESS_CHEVRON: { key: string; label: string; count: number; unit: string }[] = [
  { key: 'Inflow', label: 'Inflow', count: 85, unit: 'MTD inflow vehicles' },
  { key: 'Estimate', label: 'Estimate', count: 6, unit: 'pending cases' },
  { key: 'Intimation', label: 'Intimation', count: 5, unit: 'pending claims' },
  { key: 'Survey', label: 'Survey', count: 5, unit: 'pending surveys' },
  { key: 'Repair WIP', label: 'Repair (WIP)', count: 34, unit: 'vehicles on floor' },
  { key: 'Billing', label: 'Billing', count: 4, unit: 'pending bills' },
  { key: 'Delivery Order', label: 'DO', count: 4, unit: 'pending DO' },
  { key: 'Customer Payment', label: 'Cust. Payment', count: 3, unit: 'collections due' },
  { key: 'Delivery', label: 'Delivery', count: 3, unit: 'delivery queue' },
  { key: 'Insurance Payment', label: 'Ins. Payment', count: 22, unit: 'unsettled claims' },
]

export const SUMMARY_ROWS = {
  billing: [
    ['Completed MTD', '72'],
    ['Pending', '4'],
    ['Billing Value MTD', '₹24.6 L'],
    ['Avg. TAT', '2.4 Hrs'],
  ],
  do: [
    ['DO Received MTD', '68'],
    ['Pending', '4'],
    ['DO Amount Pending', '₹8.4 L'],
    ['Avg. TAT', '26 Hrs'],
  ],
  customerPay: [
    ['Received MTD', '₹22.10 L'],
    ['Pending Amount', '₹3.40 L'],
    ['Cases Pending', '6'],
    ['Avg. TAT', '4.0 Hrs'],
  ],
  delivery: [
    ['Delivered MTD', '72'],
    ['Pending', '3'],
    ['On-Time Delivery', '92%'],
    ['Avg. TAT', '6.0 Hrs'],
  ],
  insurance: [
    ['Received MTD', '₹22.50 L'],
    ['Pending Amount', '₹19.00 L'],
    ['Claims Pending', '22'],
    ['Avg. TAT', '22 Days'],
  ],
} as const

export const INSURANCE_AGEING_BUCKETS = [
  { bucket: '0-15', label: '0–15 D', amount: 4_20_000, color: '#3d9a6a' },
  { bucket: '16-30', label: '16–30 D', amount: 5_10_000, color: '#5b8def' },
  { bucket: '31-60', label: '31–60 D', amount: 4_90_000, color: '#e07a2f' },
  { bucket: '61-90', label: '61–90 D', amount: 3_10_000, color: '#c45c94' },
  { bucket: '90+', label: '>90 D', amount: 5_70_000, color: '#dc2626' },
] as const

export const EXCEPTIONS_TOTAL = 12

export const EXCEPTIONS = [
  { label: 'Repair stage overdue (>3 days)', count: 4 },
  { label: 'Insurance payment overdue (>30 days)', count: 8 },
] as const

export const TREND_MTD_DAYS = [
  { day: 'Dec 01', inflow: 26, delivery: 22 },
  { day: 'Dec 02', inflow: 31, delivery: 28 },
  { day: 'Dec 03', inflow: 28, delivery: 22 },
] as const

export const TAT_COMPLIANCE_BARS = [
  { label: 'Estimate', pct: 80 },
  { label: 'Intimation', pct: 92 },
  { label: 'Survey', pct: 85 },
  { label: 'Repair', pct: 78 },
] as const

export const DEMO_LAST_UPDATED = '03 Dec 2026, 10:45 AM'

export function formatLakh(inr: number): string {
  return `₹${(inr / 100_000).toFixed(2)} L`
}