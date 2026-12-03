import type { FloorActivityEpisode, Visit, WorkflowStage } from './types'
import { FLOOR_LANES, WORKFLOW_STAGES } from './types'

/** Demo reporting anchor — sample snapshot aligns to this cutoff (IST). */
export const DEMO_REPORTING_ISO = '2026-12-03T18:30:00.000+05:30'

const advisors = ['Rahul Mehta', 'Priya Sharma', 'Amit Verma', 'Sneha Kapoor', 'Vikram Singh']
const insurers = ['ICICI Lombard', 'HDFC ERGO', 'Tata AIG', 'National Insurance', 'Cash']
const dentors = ['Sunil Dentor', 'Rajesh D', 'Manoj K', 'Anil P']
const models = ['Nexon', 'Harrier', 'Punch', 'Altroz', 'Safari', 'Tiago', 'Tigor EV']

function isoDaysAgo(days: number, hour = 10): string {
  const d = new Date('2026-12-03T12:00:00+05:30')
  d.setDate(d.getDate() - days)
  d.setHours(hour, 0, 0, 0)
  return d.toISOString()
}

function hoursBetween(startIso: string, endIso: string): number {
  return Math.round(((new Date(endIso).getTime() - new Date(startIso).getTime()) / 3_600_000) * 10) / 10
}

export const SAMPLE_VISITS: Visit[] = []
export const SAMPLE_ACTIVITIES: FloorActivityEpisode[] = []

let visitSeq = 1
let actSeq = 1

function addVisit(partial: Omit<Visit, 'visitId'>): Visit {
  const v: Visit = { ...partial, visitId: `V-${String(visitSeq++).padStart(4, '0')}` }
  SAMPLE_VISITS.push(v)
  return v
}

function addActivity(partial: Omit<FloorActivityEpisode, 'id'>): FloorActivityEpisode {
  const a: FloorActivityEpisode = { ...partial, id: `A-${String(actSeq++).padStart(4, '0')}` }
  SAMPLE_ACTIVITIES.push(a)
  return a
}

// ── Denting: 8 pending, 3 overdue (spec reference) ───────────────────────────
const dentingPendingRegs = [
  ['RJ14AB8821', 0.5, 'Sunil Dentor', undefined, 'Panel alignment hold'],
  ['RJ14CD3340', 1.2, 'Rajesh D', undefined, 'Awaiting parts mate'],
  ['RJ14EF1199', 2.0, 'Manoj K', undefined, 'Customer approval pending'],
  ['RJ14GH5522', 3.5, 'Anil P', 'QC sample mismatch', 'Strip & refit'],
  ['RJ14JK7788', 5.0, 'Sunil Dentor', undefined, 'Rework from painter'],
  ['RJ14LM4411', 8.0, 'Rajesh D', undefined, 'Insurance supplement pending'], // overdue
  ['RJ14NP9900', 9.5, 'Manoj K', undefined, 'Dentor on leave cover'], // overdue
  ['RJ14QR2233', 11.0, 'Anil P', 'Booth capacity', 'Shift to night bay'], // overdue
]

for (let i = 0; i < dentingPendingRegs.length; i++) {
  const [reg, startDaysAgo, dentor, hold, next] = dentingPendingRegs[i] as [string, number, string, string | undefined, string]
  const receivedAt = isoDaysAgo(startDaysAgo + 4, 9)
  const startAt = isoDaysAgo(startDaysAgo, 8)
  const targetHours = 6
  const v = addVisit({
    regNumber: reg,
    model: models[i % models.length],
    jobCard: `BS-2526-${1000 + i}`,
    workshop: i % 2 === 0 ? 'Sitapura' : 'Ajmer Road',
    floor: i % 3 === 0 ? 'Floor 2' : 'Floor 3',
    advisor: advisors[i % advisors.length],
    insurer: i === 5 ? 'HDFC ERGO' : insurers[i % 4],
    kind: i === 5 ? 'insurance' : 'insurance',
    currentStage: 'Floor Assignment',
    receivedAt,
    committedDelivery: '2026-12-05T17:00:00+05:30',
    physicalPresent: true,
    claimNumber: `CLM-${8800 + i}`,
  })
  addActivity({
    visitId: v.visitId,
    lane: 'Denting Work',
    status: hold ? 'waiting' : 'active',
    assignedTo: dentor,
    startAt,
    targetHours,
    holdReason: hold,
    nextAction: next,
    expectedCompletion: '2026-12-04T18:00:00+05:30',
  })
}

// Denting completed today (3 samples for Today Completed drill)
for (let i = 0; i < 3; i++) {
  const v = addVisit({
    regNumber: `RJ14TC${700 + i}`,
    model: 'Harrier',
    jobCard: `BS-2526-${2000 + i}`,
    workshop: 'Sitapura',
    floor: 'Floor 2',
    advisor: advisors[i],
    insurer: 'Tata AIG',
    kind: 'insurance',
    currentStage: 'Painting Work',
    receivedAt: isoDaysAgo(6),
    physicalPresent: true,
  })
  const startAt = isoDaysAgo(0, 6)
  const endAt = isoDaysAgo(0, 14)
  addActivity({
    visitId: v.visitId,
    lane: 'Denting Work',
    status: 'completed',
    assignedTo: dentors[i],
    startAt,
    endAt,
    targetHours: 6,
  })
}

// Stage distribution (18 stages) — 2–4 vehicles each
WORKFLOW_STAGES.forEach((stage, idx) => {
  const count = stage === 'Parts Status' ? 5 : 2 + (idx % 3)
  for (let j = 0; j < count; j++) {
    addVisit({
      regNumber: `RJ15ST${idx}${j}`,
      model: models[(idx + j) % models.length],
      jobCard: `BS-ST${idx}-${j}`,
      workshop: j % 2 === 0 ? 'Sitapura' : 'Ajmer Road',
      floor: 'Floor 2',
      advisor: advisors[(idx + j) % advisors.length],
      insurer: insurers[idx % insurers.length],
      kind: insurers[idx % insurers.length] === 'Cash' ? 'cash' : 'insurance',
      currentStage: stage,
      receivedAt: isoDaysAgo(10 + j, 11),
      physicalPresent: stage !== 'Delivery' && stage !== 'Payment',
      deliveredAt: stage === 'Delivery' || stage === 'Payment' ? isoDaysAgo(1) : undefined,
    })
  }
})

// Physical WIP — delivered but insurer payment open
addVisit({
  regNumber: 'RJ14DEL001',
  model: 'Safari',
  jobCard: 'BS-2526-9001',
  workshop: 'Sitapura',
  floor: 'Floor 3',
  advisor: 'Priya Sharma',
  insurer: 'ICICI Lombard',
  kind: 'insurance',
  currentStage: 'Payment',
  receivedAt: isoDaysAgo(45),
  deliveredAt: isoDaysAgo(3),
  physicalPresent: false,
  claimNumber: 'CLM-9001',
  invoiceNumber: 'INV-9001',
})

// Extra floor activities (concurrent mechanical + denting on one car)
const concurrent = SAMPLE_VISITS.find((v) => v.regNumber === 'RJ14AB8821')
if (concurrent) {
  addActivity({
    visitId: concurrent.visitId,
    lane: 'Mechanical Work',
    status: 'active',
    assignedTo: 'Tech Ramesh',
    startAt: isoDaysAgo(1),
    targetHours: 4,
  })
}

// Painting / rubbing samples with overdue
for (let i = 0; i < 4; i++) {
  const v = SAMPLE_VISITS.find((x) => x.regNumber.startsWith('RJ15ST11')) ?? SAMPLE_VISITS[0]
  addActivity({
    visitId: v.visitId,
    lane: i % 2 === 0 ? 'Painting Work' : 'Rubbing Work',
    status: 'active',
    assignedTo: i % 2 === 0 ? 'Painter Mohit' : 'Rubbing Team A',
    startAt: isoDaysAgo(2 + i),
    targetHours: 8,
  })
}

export function getCutoffIso(reportingDate: string): string {
  return `${reportingDate}T18:30:00+05:30`
}

export function workshopAgeHrs(visit: Visit, cutoffIso: string): number {
  const end = visit.physicalPresent ? cutoffIso : (visit.deliveredAt ?? cutoffIso)
  return hoursBetween(visit.receivedAt, end)
}

export function activityAgeHrs(ep: FloorActivityEpisode, cutoffIso: string): number {
  const end = ep.endAt ?? cutoffIso
  return hoursBetween(ep.startAt, end)
}

export function isActivityOverdue(ep: FloorActivityEpisode, cutoffIso: string): boolean {
  if (ep.status === 'completed') return false
  return activityAgeHrs(ep, cutoffIso) > ep.targetHours
}

export function openDentingActivities(_cutoffIso: string): FloorActivityEpisode[] {
  return SAMPLE_ACTIVITIES.filter(
    (a) =>
      a.lane === 'Denting Work' &&
      (a.status === 'active' || a.status === 'waiting' || a.status === 'reopened'),
  )
}

export function dentingOverdueActivities(cutoffIso: string): FloorActivityEpisode[] {
  return openDentingActivities(cutoffIso).filter((a) => isActivityOverdue(a, cutoffIso))
}

export function dentingCompletedToday(cutoffIso: string): FloorActivityEpisode[] {
  const day = reportingDateFromCutoff(cutoffIso)
  return SAMPLE_ACTIVITIES.filter((a) => {
    if (a.lane !== 'Denting Work' || a.status !== 'completed' || !a.endAt) return false
    return a.endAt.slice(0, 10) === day
  })
}

export function reportingDateFromCutoff(cutoffIso: string): string {
  return cutoffIso.slice(0, 10)
}

export function visitById(id: string): Visit | undefined {
  return SAMPLE_VISITS.find((v) => v.visitId === id)
}

export function activitiesForVisit(visitId: string): FloorActivityEpisode[] {
  return SAMPLE_ACTIVITIES.filter((a) => a.visitId === visitId)
}