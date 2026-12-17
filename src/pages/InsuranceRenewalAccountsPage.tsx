import { useCallback, useEffect, useMemo, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { fetchRoles, isSetupMissing, type IraRoles } from '../lib/api/insuranceRenewalAccounts'
import { DashboardView } from './insuranceRenewalAccounts/DashboardView'
import { NewEntryView } from './insuranceRenewalAccounts/NewEntryView'
import { RenewalsView } from './insuranceRenewalAccounts/RenewalsView'
import { CaseDrawer } from './insuranceRenewalAccounts/CaseDrawer'
import { BankStatementView } from './insuranceRenewalAccounts/BankStatementView'
import { ReconciliationView } from './insuranceRenewalAccounts/ReconciliationView'
import { UnidentifiedView } from './insuranceRenewalAccounts/UnidentifiedView'
import { RefundsView } from './insuranceRenewalAccounts/RefundsView'
import { ReportsView } from './insuranceRenewalAccounts/ReportsView'
import { errText, type ViewProps } from './insuranceRenewalAccounts/shared'
import './insuranceRenewalAccounts/ira.css'

type Tab = 'dashboard' | 'new' | 'renewals' | 'bank' | 'reconcile' | 'unidentified' | 'refunds' | 'reports'

const TABS: Array<{ id: Tab; label: string; accounts?: boolean; enter?: boolean }> = [
  { id: 'dashboard', label: 'Dashboard' },
  { id: 'new', label: 'New Insurance Entry', enter: true },
  { id: 'renewals', label: 'All Renewals' },
  { id: 'bank', label: 'Bank Statement', accounts: true },
  { id: 'reconcile', label: 'Payment Reconciliation', accounts: true },
  { id: 'unidentified', label: 'Unidentified Payments', accounts: true },
  { id: 'refunds', label: 'Refund Management' },
  { id: 'reports', label: 'Reports' },
]

const BASE = '/insurance-renewal-accounts'

export default function InsuranceRenewalAccountsPage() {
  const location = useLocation()
  const navigate = useNavigate()
  const [roles, setRoles] = useState<IraRoles | null>(null)
  const [setupMissing, setSetupMissing] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [refreshKey, setRefreshKey] = useState(0)
  const [toast, setToast] = useState<{ msg: string; ok: boolean } | null>(null)
  const [caseId, setCaseId] = useState<number | null>(null)

  useEffect(() => {
    fetchRoles()
      .then(setRoles)
      .catch((e) => { if (isSetupMissing(e)) setSetupMissing(true); else setLoadError(errText(e, 'Could not load')) })
  }, [])

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(null), 8000)
    return () => clearTimeout(t)
  }, [toast])

  const visibleTabs = useMemo(() => TABS.filter((t) => {
    if (!roles) return false
    if (t.accounts) return roles.isAccounts
    if (t.enter) return roles.canEnter
    return true
  }), [roles])

  const seg = location.pathname.slice(BASE.length).split('/').filter(Boolean)[0] as Tab | undefined
  const tab: Tab = visibleTabs.some((t) => t.id === seg) ? (seg as Tab) : 'dashboard'
  const go = useCallback((t: Tab) => navigate(`${BASE}/${t}`), [navigate])

  const notify = useCallback((msg: string, ok = true) => setToast({ msg, ok }), [])
  const refresh = useCallback((msg?: string) => {
    setRefreshKey((k) => k + 1)
    if (msg) setToast({ msg, ok: true })
  }, [])

  if (setupMissing) {
    return (
      <div className="page ira-page">
        <div className="pagehead"><div><p className="greet">Accounts</p><h1>Insurance Renewal Accounts</h1></div></div>
        <section className="card ira-setup">
          <strong>Setup pending.</strong> The database part of this module (migration DBL-0239) is not applied yet.
          Ask the admin to apply it; this page will work as soon as it is.
        </section>
      </div>
    )
  }
  if (loadError) return <div className="page ira-page"><section className="card ira-setup">{loadError}</section></div>
  if (!roles) return <div className="page ira-page"><section className="card ira-setup ira-muted">Loading…</section></div>

  const props: ViewProps = { roles, notify, refreshKey, refresh, openCase: setCaseId }
  const roleText = [
    roles.isAdmin ? 'Admin' : null,
    roles.isAccountsManager ? 'Accounts manager' : roles.isAccounts ? 'Accounts' : null,
    roles.isInsuranceManager ? 'Insurance manager' : null,
    !roles.isAccounts && !roles.isInsuranceManager && roles.canEnter ? 'Salesperson (own cases)' : null,
  ].filter(Boolean).join(' · ')

  return (
    <div className="page ira-page">
      <div className="pagehead">
        <div>
          <p className="greet">Accounts · {roleText || 'View only'}</p>
          <h1>Insurance Renewal Accounts</h1>
          <p>Renewal entries, payment proof, bank reconciliation, discounts and refunds — one ledger per policy.</p>
        </div>
        <div className="ira-actions">
          {roles.canEnter ? <button type="button" className="btn btn--primary btn--sm" onClick={() => go('new')}>+ New entry</button> : null}
          <button type="button" className="btn btn--sm btn--ghost" onClick={() => refresh()}>Refresh</button>
        </div>
      </div>

      {toast ? <div className={`ira-toast ${toast.ok ? 'ira-ok' : 'ira-bad'}`} role="status">{toast.msg}</div> : null}

      <section className="card">
        <div className="ira-main__bar">
          <div className="tabs" role="tablist">
            {visibleTabs.map((t) => (
              <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={`tab ${tab === t.id ? 'is-active' : ''}`} onClick={() => go(t.id)}>
                {t.label}
              </button>
            ))}
          </div>
        </div>
        <div className="ira-tabpanel">
          {tab === 'dashboard' ? <DashboardView {...props} /> : null}
          {tab === 'new' ? <NewEntryView {...props} /> : null}
          {tab === 'renewals' ? <RenewalsView {...props} /> : null}
          {tab === 'bank' ? <BankStatementView {...props} /> : null}
          {tab === 'reconcile' ? <ReconciliationView {...props} /> : null}
          {tab === 'unidentified' ? <UnidentifiedView {...props} /> : null}
          {tab === 'refunds' ? <RefundsView {...props} /> : null}
          {tab === 'reports' ? <ReportsView {...props} /> : null}
        </div>
      </section>

      {caseId !== null ? <CaseDrawer {...props} id={caseId} onClose={() => setCaseId(null)} /> : null}
    </div>
  )
}
