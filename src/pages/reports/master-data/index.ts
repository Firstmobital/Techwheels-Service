import MasterDataNullCountsReport from './MasterDataNullCountsReport'
import type { ReportDefinition } from '../types'

import { MASTER_DATA_CATEGORY } from './category'

export { MASTER_DATA_CATEGORY }

export const MASTER_DATA_REPORTS: ReportDefinition[] = [
  {
    id: 'master-data-null-counts',
    categoryId: 'master-data',
    label: 'All Service Data Null Counts',
    description: 'Shows null counts and completeness for each column in all_service_data.',
    cardHint: 'Best for data quality validation before report analysis.',
    Component: MasterDataNullCountsReport,
  },
]
