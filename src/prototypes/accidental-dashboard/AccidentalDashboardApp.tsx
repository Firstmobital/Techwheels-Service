import { Navigate, Route, Routes } from 'react-router-dom'
import { DashboardProvider } from './DashboardContext'
import { DashboardLayout } from './components/DashboardLayout'
import { ExecutiveDashboardPage } from './pages/ExecutiveDashboardPage'
import { ModulePage } from './pages/ModulePage'
import { SIDEBAR_ROUTES } from './navigation'

const MODULE_COPY: Record<string, { title: string; description: string }> = {
  inflow: { title: 'Vehicle Inflow', description: 'Today and MTD received, insurer and advisor mix — click any segment for vehicles.' },
  'estimate-intimation': { title: 'Estimate & Intimation', description: 'Pending, supplementary estimates, approvals and overdue queues.' },
  survey: { title: 'Survey Management', description: 'Surveyor assignment, documents and TAT compliance.' },
  'floor-wip': { title: 'Floor-wise WIP', description: 'Toggle floor vs activity — use Executive page Kanban for denting reference drill-downs.' },
  billing: { title: 'Billing Management', description: 'Revenue categories, pending bills and billing TAT.' },
  'delivery-order': { title: 'Delivery Order', description: 'DO pendency, approvals and insurer-wise queues.' },
  'customer-payment': { title: 'Customer Payment', description: 'Receipts, partial payments and collection ageing.' },
  'vehicle-delivery': { title: 'Vehicle Delivery', description: 'Ready, planned and committed vs actual handovers.' },
  'insurance-payment': { title: 'Insurance Payment', description: 'Receivables, settlements and insurer ageing buckets.' },
  analytics: { title: 'Business Analytics', description: 'Chart drill-downs carry period and filters into detail lists.' },
  exceptions: { title: 'Exceptions & Escalations', description: 'Cross-process overdue and QC failures with next actions.' },
  reports: { title: 'Reports & Downloads', description: 'Excel/PDF exports honour active filters and reporting cutoff.' },
  settings: { title: 'Settings & TAT Configuration', description: 'Targets per process and floor activity (prototype view).' },
}

type Props = { basePath?: string }

export default function AccidentalDashboardApp({ basePath = '/prototype/accidental-dashboard' }: Props) {
  return (
    <DashboardProvider basePath={basePath}>
      <Routes>
        <Route path={basePath} element={<DashboardLayout />}>
          <Route index element={<ExecutiveDashboardPage />} />
          {SIDEBAR_ROUTES.filter((r) => r.path).map((r) => {
            const copy = MODULE_COPY[r.path] ?? { title: r.label, description: '' }
            return <Route key={r.path} path={r.path} element={<ModulePage title={copy.title} description={copy.description} />} />
          })}
          <Route path="*" element={<Navigate to={basePath} replace />} />
        </Route>
      </Routes>
    </DashboardProvider>
  )
}