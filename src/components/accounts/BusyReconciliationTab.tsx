import { useState } from 'react'
import type { AccountsPermissions } from '../../lib/api/accountsProcess'
import type { BodyshopFilter, MechanicalFilter } from '../../lib/api/accountsDesk'
import BusyReconAdminSection from './BusyReconAdminSection'
import BusyReconExceptionsSection from './BusyReconExceptionsSection'
import BusyReconWorkflowPanel from './BusyReconWorkflowPanel'

type Props = {
  perms: AccountsPermissions
  flash: (msg: string, ok?: boolean) => void
  mechFilter: MechanicalFilter
  bsFilter: BodyshopFilter
  branch: string
}

export default function BusyReconciliationTab({ perms, flash, mechFilter, bsFilter, branch }: Props) {
  const [refreshKey, setRefreshKey] = useState(0)

  function bumpRefresh() {
    setRefreshKey((k) => k + 1)
  }

  return (
    <div className="busy-recon">
      <BusyReconWorkflowPanel
        perms={perms}
        flash={flash}
        mechFilter={mechFilter}
        bsFilter={bsFilter}
        branch={branch}
        onRefresh={bumpRefresh}
      />
      <BusyReconExceptionsSection branch={branch} refreshKey={refreshKey} flash={flash} />
      <BusyReconAdminSection
        perms={perms}
        flash={flash}
        branch={branch}
        refreshKey={refreshKey}
        onCorrected={bumpRefresh}
      />
    </div>
  )
}