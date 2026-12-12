import DriverOperationsReport from './DriverOperationsReport'
import type { ReportDefinition } from '../types'

import { DRIVERS_CATEGORY } from './category'

export { DRIVERS_CATEGORY }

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
