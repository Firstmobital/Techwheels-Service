import DriverOperationsReport from './DriverOperationsReport'
import type { ReportCategoryDefinition, ReportDefinition } from '../types'

export const DRIVERS_CATEGORY: ReportCategoryDefinition = {
  id: 'drivers',
  label: 'Drivers',
  description: 'Pickup & drop trips: driver performance, on-time, turnaround, duty KM and proof.',
}

export const DRIVERS_REPORTS: ReportDefinition[] = [
  {
    id: 'driver-operations',
    categoryId: 'drivers',
    label: 'Driver Operations',
    description: 'Trips per driver and day, on-time %, pickup / drop time, duty KM, cancellations and missing proof.',
    cardHint: 'Best for the driver coordinator and monthly incentive input.',
    Component: DriverOperationsReport,
  },
]
