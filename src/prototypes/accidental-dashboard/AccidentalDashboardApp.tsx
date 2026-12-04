import { DashboardProvider } from './DashboardContext'
import { DashboardLayout } from './components/DashboardLayout'

type Props = { basePath?: string }

/** Single-page exec dashboard — routing lives in App.tsx (`/bodyshop-dashboard`). */
export default function AccidentalDashboardApp({ basePath = '/bodyshop-dashboard' }: Props) {
  return (
    <DashboardProvider basePath={basePath}>
      <DashboardLayout />
    </DashboardProvider>
  )
}