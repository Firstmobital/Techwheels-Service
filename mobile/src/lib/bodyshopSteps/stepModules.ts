/**
 * Step modules on the app home page: one module per Repair Tracker step (1–4), each listing only the
 * cars waiting at that step. A car leaves the list by itself when it moves to the next step.
 */
import { applyTrackerFilter, isMine, type TrackerCard } from './trackerApp'

export type StepModuleStep = 1 | 2 | 3 | 4

export type StepModule = {
  step: StepModuleStep
  title: string
  /** what the person does here, shown under the title */
  doing: string
  /** screen that opens for one car */
  pathname: '/bodyshop-receive/[id]' | '/bodyshop-estimate/[id]' | '/bodyshop-insurance/[id]'
  empty: string
}

export const STEP_MODULES: Record<StepModuleStep, StepModule> = {
  1: {
    step: 1,
    title: 'Receive the car',
    doing: 'Car details, papers, accident, driver, signed claim form, promised date',
    pathname: '/bodyshop-receive/[id]',
    empty: 'No car is waiting to be received.',
  },
  2: {
    step: 2,
    title: 'Make the estimate',
    doing: 'Car photos, estimate amount and file; customer OK for cash cars',
    pathname: '/bodyshop-estimate/[id]',
    empty: 'No car is waiting for an estimate.',
  },
  3: {
    step: 3,
    title: 'Tell the insurance company',
    doing: 'Claim intimation no. from the insurer portal',
    pathname: '/bodyshop-insurance/[id]',
    empty: 'No car is waiting for a claim no.',
  },
  4: {
    step: 4,
    title: 'Survey & approval',
    doing: 'Documents, survey, approval copy, approved amount, customer share',
    pathname: '/bodyshop-insurance/[id]',
    empty: 'No car is waiting for survey or approval.',
  },
}

export function parseStepModuleStep(v: unknown): StepModuleStep | null {
  const n = Number(Array.isArray(v) ? v[0] : v)
  return n === 1 || n === 2 || n === 3 || n === 4 ? n : null
}

/** Cars at this step, overdue first; "mine" keeps only the advisor's own cars. */
export function carsAtStep(
  cards: TrackerCard[],
  step: StepModuleStep,
  f: { mineOnly: boolean; query: string; myCodes: ReadonlySet<string> },
): TrackerCard[] {
  return applyTrackerFilter(cards, { view: f.mineOnly ? 'mine' : 'all', step, query: f.query, myCodes: f.myCodes })
}

export function countAtStep(cards: TrackerCard[], step: StepModuleStep, myCodes: ReadonlySet<string>): { all: number; mine: number } {
  const at = cards.filter((c) => c.step === step)
  return { all: at.length, mine: at.filter((c) => isMine(c, myCodes)).length }
}
