import { Navigate, Route, Routes } from 'react-router-dom'
import { DashboardProvider } from './DashboardContext'
import { DashboardLayout } from './components/DashboardLayout'
import { ExecutiveDashboardPage } from './pages/ExecutiveDashboardPage'

type Props = { basePath?: string }

export default function AccidentalDashboardApp({ basePath = '/bodyshop-dashboard' }: Props) {
  return (
    <DashboardProvider basePath={basePath}>
      <Routes>
        <Route path={basePath} element={<DashboardLayout />}>
          <Route index element={<ExecutiveDashboardPage />} />
          <Route path="*" element={<Navigate to={basePath} replace />} />
        </Route>
      </Routes>
    </DashboardProvider>
  )
}