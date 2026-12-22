/**
 * Driver Management — coordinator console for pickup & drop trips (DRIVER-001 Phase 4).
 * Reads driver_trips (one row per leg) instead of service_bookings. Every change goes
 * through the DBL-0197 RPCs: assign by employee code, schedule, ready for drop,
 * cancel, logged override. Drivers work the trips in the mobile app.
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { exportToCSV, generateExportFilename } from '../lib/exportUtils'
import { parseLocationDetails } from '../lib/locationParser'
import {
  assignDriverTrip,
  countReadyDrops,
  listDriverTrips,
  listDrivers,
  listLatestTripPings,
  markReadyForDrop,
  type DriverEmployee,
  type DriverTrip,
} from '../lib/api/driverTrips'
import { canReassign, istDateOf, isTripClosed, isTripUnderway } from '../lib/driverTripStatus'
import DriverTripDrawer from '../components/driver/DriverTripDrawer'
import DriverPaySettings from '../components/driver/DriverPaySettings'
import DriverTracker from '../components/driver/DriverTracker'
import DriverTripWhatsAppPanel from '../components/driver/DriverTripWhatsAppPanel'
import { formatIst, tripLabel } from '../lib/driverTripUi'

type DatePreset = 'today' | 'tomorrow' | 'week' | 'open' | 'custom'
type Group = 'unassigned' | 'ready_drop' | 'to_start' | 'on_road' | 'waiting' | 'done' | 'cancelled'
type GroupFilter = 'all' | Group | 'late'

const GROUP_META: Record<Group, { label: string; icon: string; bg: string; color: string; border: string }> = {
  unassigned: { label: 'Unassigned', icon: '❗', bg: '#fff7ed', color: '#9a3412', border: '#fed7aa' },
  to_start: { label: 'To start', icon: '🕒', bg: '#eff6ff', color: '#1d4ed8', border: '#bfdbfe' },
  on_road: { label: 'On the road', icon: '🚗', bg: '#fef3c7', color: '#92400e', border: '#fcd34d' },
  ready_drop: { label: 'Ready for drop', icon: '🏠', bg: '#faf5ff', color: '#7e22ce', border: '#d8b4fe' },
  waiting: { label: 'Waiting for vehicle', icon: '🔧', bg: '#f5f3ff', color: '#6d28d9', border: '#ddd6fe' },
  done: { label: 'Done', icon: '✅', bg: '#dcfce7', color: '#166534', border: '#86efac' },
  cancelled: { label: 'Cancelled', icon: '✕', bg: '#f1f5f9', color: '#64748b', border: '#e2e8f0' },
}

function groupOf(t: DriverTrip): Group {
  if (t.status === 'completed') return 'done'
  if (t.status === 'cancelled') return 'cancelled'
  if (t.status === 'pending') return t.trip_type === 'pickup' ? 'unassigned' : t.ready_for_drop_at ? 'ready_drop' : 'waiting'
  if (t.status === 'assigned' || t.status === 'accepted') return 'to_start'
  return 'on_road'
}

function isLate(t: DriverTrip, now: number): boolean {
  if (!t.scheduled_at || isTripClosed(t.status)) return false
  if (!['pending', 'assigned', 'accepted'].includes(t.status)) return false
  if (t.trip_type === 'drop' && !t.ready_for_drop_at) return false
  return Date.parse(t.scheduled_at) < now
}

function istDay(offset = 0): string {
  return istDateOf(new Date(Date.now() + offset * 86_400_000).toISOString())!
}

function tripMapsUrl(t: DriverTrip): string {
  if (t.gps_lat !== null && t.gps_lng !== null) return `https://www.google.com/maps/search/?api=1&query=${t.gps_lat},${t.gps_lng}`
  return parseLocationDetails(t.address).mapsUrl
}

const chip = (m: { bg: string; color: string; border: string }): React.CSSProperties => ({
  fontSize: '0.7rem', fontWeight: 800, padding: '0.15rem 0.5rem', borderRadius: 12,
  background: m.bg, color: m.color, border: `1px solid ${m.border}`, whiteSpace: 'nowrap',
})
const toolbarSelect: React.CSSProperties = {
  padding: '0.4rem 0.65rem', fontSize: '0.78rem', border: '1.5px solid #cbd5e1', borderRadius: 8,
  background: '#f8fafc', fontWeight: 700, color: '#0f172a',
}
const headerBtn: React.CSSProperties = {
  background: '#fff', color: '#334155', border: '1px solid #cbd5e1', borderRadius: 6,
  padding: '0.4rem 0.8rem', fontSize: '0.78rem', fontWeight: 700, cursor: 'pointer',
}

export default function DriverManagementPage() {
  const navigate = useNavigate()
  const [trips, setTrips] = useState<DriverTrip[]>([])
  const [drivers, setDrivers] = useState<DriverEmployee[]>([])
  const [pings, setPings] = useState<Record<number, { lat: number; lng: number; at: string }>>({})
  const [branches, setBranches] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [savingId, setSavingId] = useState<number | null>(null)
  const [now, setNow] = useState(() => Date.now())

  const [datePreset, setDatePreset] = useState<DatePreset>('today')
  const [customDate, setCustomDate] = useState(istDay())
  const [searchQuery, setSearchQuery] = useState('')
  const [tripType, setTripType] = useState<'all' | 'pickup' | 'drop'>('all')
  const [selectedDriver, setSelectedDriver] = useState('all')
  const [selectedBranch, setSelectedBranch] = useState('all')
  const [groupFilter, setGroupFilter] = useState<GroupFilter>('all')
  const [viewMode, setViewMode] = useState<'tracker' | 'table' | 'board'>('tracker')
  const [trackerKey, setTrackerKey] = useState(0)
  const [readyDrops, setReadyDrops] = useState(0)
  const [paySettingsOpen, setPaySettingsOpen] = useState(false)
  const [openTripId, setOpenTripId] = useState<number | null>(null)
  const [printModalOpen, setPrintModalOpen] = useState(false)
  const [printDriverSelect, setPrintDriverSelect] = useState('all')
  const [waPanelOpen, setWaPanelOpen] = useState(false)

  useEffect(() => {
    void (async () => {
      const [driverRes, branchRes] = await Promise.all([
        listDrivers(),
        supabase.from('service_branches').select('name').order('name'),
      ])
      if (driverRes.data) setDrivers(driverRes.data)
      else if (driverRes.error) setError(driverRes.error)
      if (branchRes.data) setBranches((branchRes.data as { name: string }[]).map((b) => b.name))
    })()
  }, [])

  const load = useCallback(async () => {
    setError('')
    const today = istDay()
    const ranges: Parameters<typeof listDriverTrips>[0][] = []
    if (datePreset === 'today') {
      ranges.push({ from: today, to: today, includeClosed: true })
      // Carry over anything still open from earlier days.
      ranges.push({ to: istDay(-1), includeClosed: false })
    } else if (datePreset === 'tomorrow') {
      ranges.push({ from: istDay(1), to: istDay(1), includeClosed: true })
    } else if (datePreset === 'week') {
      ranges.push({ from: today, to: istDay(6), includeClosed: true })
    } else if (datePreset === 'custom') {
      ranges.push({ from: customDate, to: customDate, includeClosed: true })
    } else {
      ranges.push({ includeClosed: false })
    }
    const results = await Promise.all(ranges.map((r) => listDriverTrips(r)))
    const failed = results.find((r) => r.error)
    if (failed?.error) setError(failed.error)
    const byId = new Map<number, DriverTrip>()
    for (const r of results) for (const t of r.data ?? []) byId.set(t.id, t)
    const list = Array.from(byId.values())
    setTrips(list)
    const live = list.filter((t) => isTripUnderway(t.trip_type, t.status)).map((t) => t.id)
    const pingRes = await listLatestTripPings(live)
    setPings(pingRes.data ?? {})
    setNow(Date.now())
    setLoading(false)
  }, [datePreset, customDate])

  // The tracker loads its own (last 3 days); the trip list loads only when it is opened.
  const showsTrips = viewMode !== 'tracker'
  useEffect(() => {
    if (!showsTrips) return
    setLoading(true)
    void load()
    const timer = window.setInterval(() => void load(), 60_000)
    return () => window.clearInterval(timer)
  }, [load, showsTrips])

  // Cars whose work is completed on the floor and that no driver has yet: shown on the first screen too.
  useEffect(() => {
    if (showsTrips) return
    let live = true
    const read = () => void countReadyDrops(selectedBranch === 'all' ? null : selectedBranch).then((n) => { if (live) setReadyDrops(n) })
    read()
    const timer = window.setInterval(read, 60_000)
    return () => { live = false; window.clearInterval(timer) }
  }, [showsTrips, selectedBranch, trackerKey])

  function replaceTrip(updated: DriverTrip) {
    setTrackerKey((n) => n + 1)
    setTrips((prev) => prev.map((t) => (t.id === updated.id ? updated : t)))
  }

  async function handleAssign(trip: DriverTrip, code: string) {
    setSavingId(trip.id)
    const res = await assignDriverTrip(trip.id, code || null)
    setSavingId(null)
    if (res.error || !res.data) {
      window.alert(`Could not assign driver: ${res.error ?? 'unknown error'}`)
      return
    }
    replaceTrip(res.data)
  }

  async function handleReady(trip: DriverTrip) {
    if (!window.confirm(`Mark ${trip.reg_number} ready for drop?`)) return
    setSavingId(trip.id)
    const res = await markReadyForDrop({ bookingId: trip.booking_id, receptionEntryId: trip.booking_id ? null : trip.reception_entry_id })
    setSavingId(null)
    if (res.error || !res.data) {
      window.alert(`Could not mark ready: ${res.error ?? 'unknown error'}`)
      return
    }
    replaceTrip(res.data)
  }

  // Filters except the status group (KPI counts use this set).
  const baseFiltered = useMemo(() => {
    const q = searchQuery.toLowerCase().trim()
    return trips.filter((t) => {
      if (tripType !== 'all' && t.trip_type !== tripType) return false
      if (selectedDriver === 'none' && t.driver_employee_code) return false
      if (selectedDriver !== 'all' && selectedDriver !== 'none' && t.driver_employee_code !== selectedDriver) return false
      if (selectedBranch !== 'all' && (t.branch ?? '').toLowerCase() !== selectedBranch.toLowerCase()) return false
      if (q) {
        const hay = [t.reg_number, t.customer_name, t.customer_phone, t.address, t.model, t.driver_name, String(t.booking_id ?? '')]
          .join(' ').toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [trips, tripType, selectedDriver, selectedBranch, searchQuery])

  const counts = useMemo(() => {
    const c: Record<Group | 'late', number> = { unassigned: 0, ready_drop: 0, to_start: 0, on_road: 0, waiting: 0, done: 0, cancelled: 0, late: 0 }
    for (const t of baseFiltered) {
      c[groupOf(t)]++
      if (isLate(t, now)) c.late++
    }
    return c
  }, [baseFiltered, now])

  const filtered = useMemo(() => {
    const list = baseFiltered.filter((t) => {
      if (groupFilter === 'all') return groupOf(t) !== 'cancelled'
      if (groupFilter === 'late') return isLate(t, now)
      return groupOf(t) === groupFilter
    })
    const order: Record<Group, number> = { unassigned: 0, ready_drop: 1, to_start: 2, on_road: 3, waiting: 4, done: 5, cancelled: 6 }
    return list.sort((a, b) => {
      const g = order[groupOf(a)] - order[groupOf(b)]
      if (g !== 0) return g
      const sa = a.scheduled_at ? Date.parse(a.scheduled_at) : Number.MAX_SAFE_INTEGER
      const sb = b.scheduled_at ? Date.parse(b.scheduled_at) : Number.MAX_SAFE_INTEGER
      return sa - sb || a.id - b.id
    })
  }, [baseFiltered, groupFilter, now])

  function handleExport() {
    exportToCSV(
      filtered.map((t) => {
        const loc = parseLocationDetails(t.address)
        return {
          'Trip ID': t.id,
          'Trip Type': t.trip_type === 'pickup' ? 'Pickup' : 'Drop',
          'Booking ID': t.booking_id ?? '',
          'Reception Entry ID': t.reception_entry_id ?? '',
          'Reg Number': t.reg_number,
          Model: t.model ?? '',
          'Customer Name': t.customer_name ?? '',
          'Customer Phone': t.customer_phone ?? '',
          Scheduled: formatIst(t.scheduled_at),
          Address: loc.cleanAddress,
          'GPS Latitude': t.gps_lat ?? loc.lat ?? '',
          'GPS Longitude': t.gps_lng ?? loc.lng ?? '',
          'Google Maps URL': tripMapsUrl(t),
          Driver: t.driver_name ?? 'Unassigned',
          'Driver Code': t.driver_employee_code ?? '',
          Status: tripLabel(t),
          Started: formatIst(t.started_at),
          Completed: formatIst(t.completed_at),
          'KM Start': t.odometer_start ?? '',
          'KM End': t.odometer_end ?? '',
          'Signed By': t.customer_signed_name ?? '',
          'Handed Over To': t.handed_over_to_name ?? '',
          Branch: t.branch ?? '',
        }
      }),
      generateExportFilename('Driver_Trips'),
    )
  }

  const dateLabel = datePreset === 'today' ? `Today (${istDay()})` : datePreset === 'tomorrow' ? `Tomorrow (${istDay(1)})`
    : datePreset === 'week' ? `${istDay()} to ${istDay(6)}` : datePreset === 'custom' ? customDate : 'All open trips'

  const driverName = (code: string | null) => drivers.find((d) => d.employee_code === code)?.employee_name ?? code ?? '—'

  const renderDriverSelect = (t: DriverTrip, compact = false) => (
    <select
      disabled={savingId === t.id || !canReassign(t.status)}
      value={t.driver_employee_code ?? ''}
      onClick={(e) => e.stopPropagation()}
      onChange={(e) => void handleAssign(t, e.target.value)}
      title={canReassign(t.status) ? 'Assign driver' : 'Trip has started — driver fixed'}
      style={{
        border: '1px solid #cbd5e1', borderRadius: 6, padding: compact ? '0.15rem 0.3rem' : '0.3rem 0.5rem',
        fontSize: compact ? '0.7rem' : '0.78rem', fontWeight: 700,
        background: t.driver_employee_code ? '#f0fdf4' : '#fff', color: t.driver_employee_code ? '#15803d' : '#334155',
        maxWidth: compact ? 150 : 190,
      }}
    >
      <option value="">— Select driver —</option>
      {drivers.map((d) => <option key={d.employee_code} value={d.employee_code}>🚗 {d.employee_name}</option>)}
      {t.driver_employee_code && !drivers.some((d) => d.employee_code === t.driver_employee_code) && (
        <option value={t.driver_employee_code}>{t.driver_name ?? t.driver_employee_code}</option>
      )}
    </select>
  )

  const statusChip = (t: DriverTrip) => (
    <span style={{ display: 'inline-flex', gap: 4, flexWrap: 'wrap' }}>
      <span style={chip(GROUP_META[groupOf(t)])}>{tripLabel(t)}</span>
      {isLate(t, now) && <span style={chip({ bg: '#fef2f2', color: '#b91c1c', border: '#fecaca' })}>Late</span>}
    </span>
  )

  const typeBadge = (t: DriverTrip) => (
    <span style={chip(t.trip_type === 'pickup'
      ? { bg: '#ecfdf5', color: '#047857', border: '#a7f3d0' }
      : { bg: '#fdf4ff', color: '#86198f', border: '#f5d0fe' })}>
      {t.trip_type === 'pickup' ? '🚐 Pickup' : '🏠 Drop'}
    </span>
  )

  return (
    <div style={{ display: 'flex', flexDirection: 'column', minHeight: '100vh', background: '#f8fafc', color: '#0f172a', fontFamily: 'inherit' }}>
      {/* Header */}
      <div style={{ background: '#fff', borderBottom: '1px solid #e2e8f0', padding: '0.75rem 1.4rem', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexShrink: 0 }}>
        <div>
          <h1 style={{ margin: 0, fontSize: '1.15rem', fontWeight: 800, color: '#1e293b' }}>Driver Management</h1>
          <p style={{ margin: '0.15rem 0 0', fontSize: '0.75rem', color: '#64748b' }}>
            Pickup & drop trips — assign drivers, follow progress live, check photos and signatures
          </p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
          <button type="button" onClick={() => (showsTrips ? void load() : setTrackerKey((n) => n + 1))} style={headerBtn}>🔄 Refresh</button>
          <button type="button" onClick={() => navigate('/reports/drivers/driver-operations')} style={headerBtn}>📊 Driver report</button>
          <button type="button" onClick={() => setWaPanelOpen(true)} style={headerBtn}>💬 Customer WhatsApp</button>
          {showsTrips && <>
          <button type="button" onClick={() => setPrintModalOpen(true)} style={headerBtn}>🖨️ Print Sheet</button>
          <button type="button" onClick={handleExport} style={{ ...headerBtn, background: '#2563eb', color: '#fff', border: 'none' }}>📥 Export CSV</button>
          </>}
        </div>
      </div>

      <div style={{ background: '#fff', borderBottom: '1px solid #e2e8f0', padding: '0.5rem 1.4rem', display: 'flex', gap: '0.65rem', alignItems: 'center', flexShrink: 0 }}>
        <div style={{ display: 'flex', gap: '0.25rem', background: '#f1f5f9', padding: '0.2rem', borderRadius: 8 }}>
          {([['tracker', '📍 Tracker & payments'], ['table', '📋 Assign trips'], ['board', '👥 Driver board']] as ['tracker' | 'table' | 'board', string][]).map(([k, label]) => (
            <button key={k} type="button" onClick={() => setViewMode(k)}
              style={{ padding: '0.35rem 0.65rem', border: 'none', borderRadius: 6, fontSize: '0.74rem', fontWeight: 800, cursor: 'pointer', background: viewMode === k ? '#2563eb' : 'transparent', color: viewMode === k ? '#fff' : '#64748b' }}>
              {label}
            </button>
          ))}
        </div>
        {!showsTrips && branches.length > 0 && (
          <select aria-label="Branch" value={selectedBranch} onChange={(e) => setSelectedBranch(e.target.value)} style={toolbarSelect}>
            <option value="all">All branches</option>
            {branches.map((b) => <option key={b} value={b}>{b}</option>)}
          </select>
        )}
      </div>

      {showsTrips && <>
      {/* KPI strip (click to filter) */}
      <div style={{ background: '#fff', borderBottom: '1px solid #e2e8f0', padding: '0.6rem 1.4rem', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '0.6rem', flexShrink: 0 }}>
        {(['unassigned', 'ready_drop', 'to_start', 'on_road', 'waiting', 'done'] as Group[]).map((g) => {
          const m = GROUP_META[g]
          const active = groupFilter === g
          return (
            <button key={g} type="button" onClick={() => setGroupFilter(active ? 'all' : g)}
              style={{ textAlign: 'left', background: active ? m.bg : '#f8fafc', border: `1.5px solid ${active ? m.color : '#e2e8f0'}`, borderRadius: 8, padding: '0.5rem 0.75rem', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
              <span style={{ fontSize: '1.05rem' }}>{m.icon}</span>
              <span>
                <span style={{ display: 'block', fontSize: '1.15rem', fontWeight: 800, color: m.color, lineHeight: 1 }}>{counts[g]}</span>
                <span style={{ display: 'block', fontSize: '0.66rem', fontWeight: 700, color: '#64748b', textTransform: 'uppercase', marginTop: 2 }}>{m.label}</span>
              </span>
            </button>
          )
        })}
        <button type="button" onClick={() => setGroupFilter(groupFilter === 'late' ? 'all' : 'late')}
          style={{ textAlign: 'left', background: groupFilter === 'late' ? '#fef2f2' : '#f8fafc', border: `1.5px solid ${groupFilter === 'late' ? '#b91c1c' : '#e2e8f0'}`, borderRadius: 8, padding: '0.5rem 0.75rem', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
          <span style={{ fontSize: '1.05rem' }}>⏰</span>
          <span>
            <span style={{ display: 'block', fontSize: '1.15rem', fontWeight: 800, color: '#b91c1c', lineHeight: 1 }}>{counts.late}</span>
            <span style={{ display: 'block', fontSize: '0.66rem', fontWeight: 700, color: '#64748b', textTransform: 'uppercase', marginTop: 2 }}>Late to start</span>
          </span>
        </button>
      </div>

      {/* Toolbar */}
      <div style={{ background: '#fff', borderBottom: '1px solid #e2e8f0', padding: '0.65rem 1.4rem', display: 'flex', gap: '0.65rem', flexWrap: 'wrap', alignItems: 'center', flexShrink: 0 }}>
        <input
          style={{ flex: '1 1 220px', maxWidth: 300, padding: '0.42rem 0.65rem', fontSize: '0.8rem', border: '1.5px solid #cbd5e1', borderRadius: 8, background: '#f8fafc' }}
          placeholder="🔍 Reg no, customer, phone, address, driver…"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
        />
        <div style={{ display: 'flex', gap: '0.25rem', background: '#f1f5f9', padding: '0.2rem', borderRadius: 8 }}>
          {([['today', 'Today'], ['tomorrow', 'Tomorrow'], ['week', '7 days'], ['open', 'All open']] as [DatePreset, string][]).map(([k, label]) => (
            <button key={k} type="button" onClick={() => setDatePreset(k)}
              style={{ padding: '0.3rem 0.6rem', border: 'none', borderRadius: 6, fontSize: '0.74rem', fontWeight: 800, cursor: 'pointer', background: datePreset === k ? '#fff' : 'transparent', color: datePreset === k ? '#0f172a' : '#64748b', boxShadow: datePreset === k ? '0 1px 3px rgba(0,0,0,0.08)' : 'none' }}>
              {label}
            </button>
          ))}
        </div>
        <input type="date" value={customDate}
          onChange={(e) => { setCustomDate(e.target.value); setDatePreset('custom') }}
          style={{ ...toolbarSelect, padding: '0.38rem 0.6rem', border: `1.5px solid ${datePreset === 'custom' ? '#2563eb' : '#cbd5e1'}` }} />
        <select value={selectedDriver} onChange={(e) => setSelectedDriver(e.target.value)} style={toolbarSelect}>
          <option value="all">All drivers ({drivers.length})</option>
          <option value="none">Unassigned only</option>
          {drivers.map((d) => <option key={d.employee_code} value={d.employee_code}>🚗 {d.employee_name}</option>)}
        </select>
        <select value={tripType} onChange={(e) => setTripType(e.target.value as 'all' | 'pickup' | 'drop')} style={toolbarSelect}>
          <option value="all">Pickups & drops</option>
          <option value="pickup">🚐 Pickups</option>
          <option value="drop">🏠 Drops</option>
        </select>
        {branches.length > 0 && (
          <select value={selectedBranch} onChange={(e) => setSelectedBranch(e.target.value)} style={toolbarSelect}>
            <option value="all">All branches</option>
            {branches.map((b) => <option key={b} value={b}>{b}</option>)}
          </select>
        )}
        <select value={groupFilter} onChange={(e) => setGroupFilter(e.target.value as GroupFilter)} style={toolbarSelect}>
          <option value="all">All active + done</option>
          {(Object.keys(GROUP_META) as Group[]).map((g) => <option key={g} value={g}>{GROUP_META[g].label}</option>)}
          <option value="late">Late to start</option>
        </select>
      </div>
      </>}

      {error && (
        <div style={{ background: '#fef2f2', color: '#dc2626', padding: '0.55rem 1.4rem', fontSize: '0.8rem', borderBottom: '1px solid #fecaca', display: 'flex', justifyContent: 'space-between' }}>
          <span>⚠️ {error}</span>
          <button type="button" onClick={() => setError('')} style={{ background: 'none', border: 'none', color: '#dc2626', cursor: 'pointer', fontWeight: 800 }}>✕</button>
        </div>
      )}

      <div style={{ flex: 1, overflowY: 'auto', padding: '1.2rem 1.4rem' }}>
        {!showsTrips && readyDrops > 0 && (
          <button type="button" onClick={() => { setDatePreset('open'); setGroupFilter('ready_drop'); setViewMode('table') }}
            style={{ display: 'block', width: '100%', textAlign: 'left', background: GROUP_META.ready_drop.bg, color: GROUP_META.ready_drop.color, border: `1.5px solid ${GROUP_META.ready_drop.border}`, borderRadius: 12, padding: '0.7rem 1rem', marginBottom: '1rem', fontSize: '0.88rem', fontWeight: 800, cursor: 'pointer' }}>
            🏠 {readyDrops} {readyDrops === 1 ? 'car' : 'cars'} ready for drop, no driver yet. Assign now ›
          </button>
        )}
        {!showsTrips && (
          <DriverTracker branch={selectedBranch === 'all' ? null : selectedBranch} refreshKey={trackerKey}
            onOpenTrip={setOpenTripId} onOpenSettings={() => setPaySettingsOpen(true)} />
        )}
        {showsTrips && <div style={{ fontSize: '0.74rem', color: '#64748b', marginBottom: '0.6rem' }}>
          Showing <b>{filtered.length}</b> trip legs · {dateLabel}
          {datePreset === 'today' && ' · includes trips still open from earlier days'} · refreshes every minute
        </div>}

        {!showsTrips ? null : loading ? (
          <div style={{ textAlign: 'center', padding: '4rem 1rem', color: '#334155', fontWeight: 800 }}>⏳ Loading trips…</div>
        ) : viewMode === 'table' ? (
          filtered.length === 0 ? (
            <div style={{ textAlign: 'center', padding: '4rem 1rem', background: '#fff', borderRadius: 16, border: '1.5px dashed #cbd5e1' }}>
              <div style={{ fontSize: '2.5rem' }}>🚗</div>
              <div style={{ fontSize: '1.05rem', fontWeight: 900, color: '#334155' }}>No trips for these filters</div>
              <div style={{ fontSize: '0.8rem', color: '#64748b', marginTop: 4 }}>
                Trips are created automatically from bookings with pickup/drop and from Reception entries with source “Driver Pickup”.
              </div>
            </div>
          ) : (
            <div style={{ background: '#fff', borderRadius: 16, border: '1px solid #e2e8f0', overflow: 'hidden' }}>
              <div className="table-scroll-pane">
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.82rem', textAlign: 'left' }}>
                  <thead>
                    <tr style={{ background: '#f8fafc', borderBottom: '1.5px solid #e2e8f0', color: '#475569', fontWeight: 800, fontSize: '0.72rem', textTransform: 'uppercase' }}>
                      <th style={{ padding: '0.7rem 0.9rem' }}>Vehicle</th>
                      <th style={{ padding: '0.7rem 0.9rem' }}>Customer</th>
                      <th style={{ padding: '0.7rem 0.9rem' }}>Scheduled</th>
                      <th style={{ padding: '0.7rem 0.9rem' }}>Address</th>
                      <th style={{ padding: '0.7rem 0.9rem' }}>Driver</th>
                      <th style={{ padding: '0.7rem 0.9rem' }}>Status</th>
                      <th style={{ padding: '0.7rem 0.9rem', textAlign: 'right' }}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filtered.map((t) => {
                      const loc = parseLocationDetails(t.address)
                      const mapsUrl = tripMapsUrl(t)
                      const ping = pings[t.id]
                      return (
                        <tr key={t.id} onClick={() => setOpenTripId(t.id)} style={{ borderBottom: '1px solid #f1f5f9', cursor: 'pointer' }}>
                          <td style={{ padding: '0.65rem 0.9rem' }}>
                            <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                              <span style={{ fontWeight: 900 }}>{t.reg_number}</span>
                              {typeBadge(t)}
                            </div>
                            <div style={{ fontSize: '0.7rem', color: '#64748b' }}>
                              {t.model || 'Vehicle'}
                              {t.booking_id ? ` · Bkg #${t.booking_id}` : t.reception_entry_id ? ` · Rcp #${t.reception_entry_id}` : ''}
                            </div>
                          </td>
                          <td style={{ padding: '0.65rem 0.9rem' }}>
                            <div style={{ fontWeight: 700 }}>{t.customer_name || '—'}</div>
                            {t.customer_phone && (
                              <a href={`tel:${t.customer_phone}`} onClick={(e) => e.stopPropagation()} style={{ fontSize: '0.74rem', color: '#2563eb', textDecoration: 'none' }}>📞 {t.customer_phone}</a>
                            )}
                          </td>
                          <td style={{ padding: '0.65rem 0.9rem', whiteSpace: 'nowrap' }}>
                            <div style={{ fontWeight: 700 }}>{formatIst(t.scheduled_at)}</div>
                            {t.trip_type === 'drop' && t.ready_for_drop_at && (
                              <div style={{ fontSize: '0.68rem', color: '#7e22ce' }}>Ready {formatIst(t.ready_for_drop_at)}</div>
                            )}
                          </td>
                          <td style={{ padding: '0.65rem 0.9rem', maxWidth: 280 }}>
                            <div style={{ fontSize: '0.76rem', color: '#334155', wordBreak: 'break-word' }}>{loc.cleanAddress}</div>
                            {mapsUrl && (
                              <a href={mapsUrl} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} style={{ fontSize: '0.68rem', color: '#15803d', fontWeight: 800 }}>🗺️ Map ↗</a>
                            )}
                          </td>
                          <td style={{ padding: '0.65rem 0.9rem' }} onClick={(e) => e.stopPropagation()}>
                            {renderDriverSelect(t)}
                          </td>
                          <td style={{ padding: '0.65rem 0.9rem' }}>
                            {statusChip(t)}
                            {ping && (
                              <a href={`https://www.google.com/maps/search/?api=1&query=${ping.lat},${ping.lng}`} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}
                                style={{ display: 'block', fontSize: '0.66rem', color: '#15803d', fontWeight: 700, marginTop: 3 }}>
                                📍 last seen {formatIst(ping.at)}
                              </a>
                            )}
                          </td>
                          <td style={{ padding: '0.65rem 0.9rem', textAlign: 'right', whiteSpace: 'nowrap' }} onClick={(e) => e.stopPropagation()}>
                            {t.trip_type === 'drop' && t.status === 'pending' && !t.ready_for_drop_at && (
                              <button type="button" disabled={savingId === t.id} onClick={() => void handleReady(t)}
                                style={{ fontSize: '0.7rem', fontWeight: 800, padding: '0.25rem 0.5rem', borderRadius: 6, border: '1px solid #a855f7', background: '#faf5ff', color: '#7e22ce', cursor: 'pointer', marginRight: 6 }}>
                                Ready for drop
                              </button>
                            )}
                            <button type="button" onClick={() => setOpenTripId(t.id)}
                              style={{ fontSize: '0.7rem', fontWeight: 800, padding: '0.25rem 0.6rem', borderRadius: 6, border: '1px solid #cbd5e1', background: '#fff', color: '#334155', cursor: 'pointer' }}>
                              Details ›
                            </button>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )
        ) : (
          /* Driver board */
          <div style={{ display: 'flex', gap: '1rem', overflowX: 'auto', paddingBottom: '1rem' }}>
            {[{ employee_code: '', employee_name: 'Unassigned' } as Pick<DriverEmployee, 'employee_code' | 'employee_name'>, ...drivers].map((d) => {
              const legs = filtered.filter((t) => (t.driver_employee_code ?? '') === d.employee_code)
              if (!d.employee_code && legs.length === 0) return null
              const current = legs.find((t) => isTripUnderway(t.trip_type, t.status))
              const ping = current ? pings[current.id] : undefined
              return (
                <div key={d.employee_code || 'none'} style={{ flex: '0 0 320px', background: '#f8fafc', borderRadius: 14, border: '1.5px solid #cbd5e1', display: 'flex', flexDirection: 'column', maxHeight: 'calc(100vh - 300px)' }}>
                  <div style={{ padding: '0.7rem 0.9rem', background: d.employee_code ? '#e2e8f0' : '#fff7ed', borderTopLeftRadius: 12, borderTopRightRadius: 12, borderBottom: '1px solid #cbd5e1' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span style={{ fontWeight: 900, fontSize: '0.88rem' }}>{d.employee_code ? `🚗 ${d.employee_name}` : '❗ Unassigned'}</span>
                      <span style={{ fontSize: '0.74rem', fontWeight: 900, background: '#2563eb', color: '#fff', padding: '0.05rem 0.5rem', borderRadius: 10 }}>{legs.length}</span>
                    </div>
                    {d.employee_code && (
                      <div style={{ fontSize: '0.68rem', color: '#475569', marginTop: 3 }}>
                        {current && (
                          <div style={{ marginTop: 2 }}>
                            Now: <b>{current.reg_number}</b> — {tripLabel(current)}
                            {ping && (
                              <a href={`https://www.google.com/maps/search/?api=1&query=${ping.lat},${ping.lng}`} target="_blank" rel="noreferrer" style={{ marginLeft: 4, color: '#15803d', fontWeight: 800 }}>
                                📍 {formatIst(ping.at)}
                              </a>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                  <div style={{ flex: 1, overflowY: 'auto', padding: '0.7rem', display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
                    {legs.length === 0 ? (
                      <div style={{ textAlign: 'center', padding: '1.5rem 0.5rem', color: '#94a3b8', fontSize: '0.78rem' }}>No trips</div>
                    ) : legs.map((t) => (
                      <div key={t.id} onClick={() => setOpenTripId(t.id)}
                        style={{ background: '#fff', border: '1px solid #cbd5e1', borderRadius: 10, padding: '0.65rem', cursor: 'pointer' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                          <span style={{ fontWeight: 900 }}>{t.reg_number}</span>
                          {typeBadge(t)}
                        </div>
                        <div style={{ fontSize: '0.72rem', color: '#475569', marginTop: 2 }}>{t.customer_name || '—'} · {formatIst(t.scheduled_at)}</div>
                        <div style={{ fontSize: '0.7rem', color: '#64748b', marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>📍 {parseLocationDetails(t.address).cleanAddress}</div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 6, gap: 6 }}>
                          {statusChip(t)}
                          <span onClick={(e) => e.stopPropagation()}>{renderDriverSelect(t, true)}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>

      {waPanelOpen && <DriverTripWhatsAppPanel onClose={() => setWaPanelOpen(false)} />}

      {openTripId !== null && (
        <DriverTripDrawer
          tripId={openTripId}
          drivers={drivers}
          onClose={() => setOpenTripId(null)}
          onChanged={(t) => replaceTrip(t)}
        />
      )}

      {paySettingsOpen && <DriverPaySettings branches={branches} onClose={() => { setPaySettingsOpen(false); setTrackerKey((n) => n + 1) }} />}

      {/* Print dispatch sheet */}
      {printModalOpen && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.65)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999, padding: '1rem' }}>
          <div style={{ background: '#fff', borderRadius: 16, width: '100%', maxWidth: 760, maxHeight: '90vh', overflowY: 'auto', padding: '1.5rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid #e2e8f0', paddingBottom: '0.75rem', marginBottom: '1rem' }}>
              <div style={{ fontWeight: 900, fontSize: '1.1rem' }}>🖨️ Driver Dispatch Sheet</div>
              <button type="button" onClick={() => setPrintModalOpen(false)} style={{ background: 'none', border: 'none', fontSize: '1.2rem', cursor: 'pointer' }}>✕</button>
            </div>
            <div style={{ marginBottom: '1rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <span style={{ fontSize: '0.8rem', fontWeight: 700 }}>Driver:</span>
              <select value={printDriverSelect} onChange={(e) => setPrintDriverSelect(e.target.value)} style={{ padding: '0.35rem 0.65rem', borderRadius: 6, border: '1px solid #cbd5e1', fontSize: '0.8rem', fontWeight: 700 }}>
                <option value="all">All drivers (combined)</option>
                {drivers.map((d) => <option key={d.employee_code} value={d.employee_code}>🚗 {d.employee_name}</option>)}
              </select>
            </div>
            <div style={{ border: '1px solid #e2e8f0', borderRadius: 10, padding: '1rem', background: '#fafafa', fontSize: '0.8rem' }}>
              <div style={{ textAlign: 'center', borderBottom: '1.5px solid #0f172a', paddingBottom: '0.5rem', marginBottom: '0.75rem' }}>
                <div style={{ fontWeight: 900, fontSize: '1.15rem' }}>TECHWHEELS SERVICE</div>
                <div style={{ fontSize: '0.75rem', color: '#64748b' }}>Vehicle Pickup & Drop Dispatch Sheet · {dateLabel}</div>
                {printDriverSelect !== 'all' && <div style={{ fontSize: '0.85rem', fontWeight: 800, marginTop: 3 }}>Driver: {driverName(printDriverSelect)}</div>}
              </div>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.75rem' }}>
                <thead>
                  <tr style={{ borderBottom: '1px solid #cbd5e1', background: '#f1f5f9', fontWeight: 800 }}>
                    {['#', 'Type', 'Reg No / Model', 'Customer', 'Time', 'Address', 'Driver', 'Sign'].map((x) => (
                      <th key={x} style={{ padding: '0.4rem', textAlign: 'left' }}>{x}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {filtered
                    .filter((t) => !isTripClosed(t.status))
                    .filter((t) => printDriverSelect === 'all' || t.driver_employee_code === printDriverSelect)
                    .map((t, idx) => (
                      <tr key={t.id} style={{ borderBottom: '1px solid #e2e8f0' }}>
                        <td style={{ padding: '0.45rem' }}>{idx + 1}</td>
                        <td style={{ padding: '0.45rem' }}>{t.trip_type === 'pickup' ? 'Pickup' : 'Drop'}</td>
                        <td style={{ padding: '0.45rem', fontWeight: 800 }}>{t.reg_number}<br /><span style={{ fontWeight: 400, color: '#64748b' }}>{t.model}</span></td>
                        <td style={{ padding: '0.45rem' }}>{t.customer_name}<br />{t.customer_phone}</td>
                        <td style={{ padding: '0.45rem' }}>{formatIst(t.scheduled_at)}</td>
                        <td style={{ padding: '0.45rem' }}>{parseLocationDetails(t.address).cleanAddress}</td>
                        <td style={{ padding: '0.45rem', fontWeight: 700 }}>{t.driver_name || '—'}</td>
                        <td style={{ padding: '0.45rem', borderBottom: '1px dotted #94a3b8', minWidth: 60 }} />
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.6rem', marginTop: '1.2rem' }}>
              <button type="button" onClick={() => setPrintModalOpen(false)} style={{ background: '#f1f5f9', border: '1px solid #cbd5e1', borderRadius: 8, padding: '0.45rem 1rem', fontSize: '0.8rem', fontWeight: 700, cursor: 'pointer' }}>Close</button>
              <button type="button" onClick={() => window.print()} style={{ background: '#0f172a', color: '#fff', border: 'none', borderRadius: 8, padding: '0.45rem 1.2rem', fontSize: '0.8rem', fontWeight: 800, cursor: 'pointer' }}>🖨️ Send to Printer</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
