import type { FloorActivityEpisode, FloorLane, FloorZone, Visit } from './types'
import { WORKFLOW_STAGES } from './types'

/** Demo reporting anchor — sample snapshot aligns to this cutoff (IST). */
export const DEMO_REPORTING_ISO = '2026-12-03T18:30:00.000+05:30'

export const PHYSICAL_WIP_TOTAL = 34

const advisors = ['Rahul Mehta', 'Priya Sharma', 'Amit Verma', 'Sneha Kapoor', 'Vikram Singh']
const insurers = ['ICICI Lombard', 'HDFC ERGO', 'Tata AIG', 'National Insurance', 'Cash']
const dentors = ['Sunil Dentor', 'Rajesh D', 'Manoj K', 'Anil P', 'Sunil Dentor', 'Rajesh D', 'Manoj K']
const models = ['Nexon', 'Harrier', 'Punch', 'Altroz', 'Safari', 'Tiago', 'Tigor EV']

const PRIMARY_SPLIT: { lane: FloorLane; count: number }[] = [
  { lane: 'Mechanical Work', count: 5 },
  { lane: 'Denting Work', count: 7 },
  { lane: 'Painting Work', count: 6 },
  { lane: 'Fitting Work', count: 4 },
  { lane: 'Rubbing Work', count: 3 },
  { lane: 'Quality Control', count: 3 },
  { lane: 'Re-inspection Work', count: 2 },
  { lane: 'Store Clearance', count: 2 },
  { lane: 'Billing Process', count: 2 },
]

const FLOOR_SPLIT: { zone: FloorZone; count: number }[] = [
  { zone: 'Ground Floor', count: 12 },
  { zone: 'First Floor', count: 10 },
  { zone: 'Second Floor', count: 8 },
  { zone: 'Parking / Holding', count: 4 },
]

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

const dentingHold: (string | undefined)[] = [
  undefined,
  undefined,
  'Customer approval pending',
  'QC sample mismatch',
  undefined,
  'Insurance supplement pending',
  'Dentor on leave cover',
]

const dentingStartDays = [0.5, 1.2, 2.0, 3.5, 5.0, 8.0, 9.5]

// ── 34 physical WIP with primary activity + floor zone ───────────────────────
let wipIndex = 0
const floorZones: FloorZone[] = []
for (const { zone, count } of FLOOR_SPLIT) {
  for (let i = 0; i < count; i++) floorZones.push(zone)
}

for (const { lane, count } of PRIMARY_SPLIT) {
  for (let j = 0; j < count; j++) {
    const i = wipIndex++
    const zone = floorZones[i]
    const floorLabel = zone === 'Ground Floor' ? 'Floor 1' : zone === 'First Floor' ? 'Floor 2' : zone === 'Second Floor' ? 'Floor 3' : 'Yard'
    const reg = lane === 'Denting Work' ? `RJ14DN${1000 + j}` : `RJ14WIP${String(i).padStart(3, '0')}`
    const receivedAt = isoDaysAgo(3 + (i % 8), 9)
    const v = addVisit({
      regNumber: reg,
      model: models[i % models.length],
      jobCard: `BS-2627-${4100 + i}`,
      workshop: i % 2 === 0 ? 'Sitapura' : 'Ajmer Road',
      floor: floorLabel,
      floorZone: zone,
      advisor: advisors[i % advisors.length],
      insurer: insurers[i % insurers.length],
      kind: insurers[i % insurers.length] === 'Cash' ? 'cash' : 'insurance',
      currentStage: 'Floor Assignment',
      receivedAt,
      committedDelivery: '2026-12-06T17:00:00+05:30',
      physicalPresent: true,
      primaryActivity: lane,
      claimNumber: `CLM-${9000 + i}`,
    })

    const assignees: Record<FloorLane, string> = {
      'Mechanical Work': 'Tech Ramesh',
      'Denting Work': dentors[j % dentors.length],
      'Painting Work': 'Painter Mohit',
      'Fitting Work': 'Fitter Aman',
      'Rubbing Work': 'Rubbing Team A',
      'Quality Control': 'QC Head Neha',
      'Re-inspection Work': 'Surveyor Desk',
      'Store Clearance': 'Store Raju',
      'Billing Process': 'Billing EDP',
    }

    const targetHours = lane === 'Denting Work' ? 6 : 8
    const dentIdx = j
    const startAt = lane === 'Denting Work' ? isoDaysAgo(dentingStartDays[dentIdx], 8) : isoDaysAgo(1 + (i % 4), 8)

    addActivity({
      visitId: v.visitId,
      lane,
      status: lane === 'Denting Work' && dentingHold[dentIdx] ? 'waiting' : 'active',
      assignedTo: assignees[lane],
      startAt,
      targetHours: lane === 'Denting Work' ? 6 : 8,
      holdReason: lane === 'Denting Work' ? dentingHold[dentIdx] : undefined,
      nextAction: lane === 'Denting Work' ? (dentingHold[dentIdx] ? 'Awaiting clearance' : 'Continue panel work') : `${lane} in progress`,
      expectedCompletion: '2026-12-04T18:00:00+05:30',
    })

    if (lane === 'Denting Work' && j === 0) {
      addActivity({
        visitId: v.visitId,
        lane: 'Mechanical Work',
        status: 'active',
        assignedTo: 'Tech Ramesh',
        startAt: isoDaysAgo(1),
        targetHours: 4,
      })
    }
  }
}

// Denting completed today (dashboard throughput)
for (let i = 0; i < 3; i++) {
  const v = addVisit({
    regNumber: `RJ14TC${700 + i}`,
    model: 'Harrier',
    jobCard: `BS-2627-${3000 + i}`,
    workshop: 'Sitapura',
    floor: 'Floor 2',
    floorZone: 'First Floor',
    advisor: advisors[i],
    insurer: 'Tata AIG',
    kind: 'insurance',
    currentStage: 'Floor Assignment',
    receivedAt: isoDaysAgo(6),
    physicalPresent: false,
    primaryActivity: 'Painting Work',
  })
  addActivity({
    visitId: v.visitId,
    lane: 'Denting Work',
    status: 'completed',
    assignedTo: dentors[i],
    startAt: isoDaysAgo(0, 6),
    endAt: isoDaysAgo(0, 14),
    targetHours: 6,
  })
}

// Stage drill samples — not in physical WIP
WORKFLOW_STAGES.forEach((stage, idx) => {
  const count = stage === 'Parts Status' ? 5 : 2 + (idx % 2)
  for (let j = 0; j < count; j++) {
    addVisit({
      regNumber: `RJ15ST${idx}${j}`,
      model: models[(idx + j) % models.length],
      jobCard: `BS-ST${idx}-${j}`,
      workshop: j % 2 === 0 ? 'Sitapura' : 'Ajmer Road',
      floor: 'Floor 2',
      floorZone: 'First Floor',
      advisor: advisors[(idx + j) % advisors.length],
      insurer: insurers[idx % insurers.length],
      kind: insurers[idx % insurers.length] === 'Cash' ? 'cash' : 'insurance',
      currentStage: stage,
      receivedAt: isoDaysAgo(10 + j, 11),
      physicalPresent: false,
      deliveredAt: stage === 'Payment' || stage === 'Delivery' ? isoDaysAgo(1) : undefined,
    })
  }
})

// Delivered — insurer payment open (all-open WIP scope)
addVisit({
  regNumber: 'RJ14DEL001',
  model: 'Safari',
  jobCard: 'BS-2627-9001',
  workshop: 'Sitapura',
  floor: 'Floor 3',
  floorZone: 'Second Floor',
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

export function primaryActivityCounts(): Record<FloorLane, number> {
  const out = Object.fromEntries(PRIMARY_SPLIT.map((x) => [x.lane, 0])) as Record<FloorLane, number>
  for (const v of SAMPLE_VISITS) {
    if (v.physicalPresent && v.primaryActivity) out[v.primaryActivity] = (out[v.primaryActivity] ?? 0) + 1
  }
  return out
}

export function floorZoneCounts(): Record<FloorZone, number> {
  const out: Record<FloorZone, number> = {
    'Ground Floor': 0,
    'First Floor': 0,
    'Second Floor': 0,
    'Parking / Holding': 0,
  }
  for (const v of SAMPLE_VISITS) {
    if (v.physicalPresent && v.floorZone) out[v.floorZone] += 1
  }
  return out
}