/**
 * DriverBoard — drag & drop board for pickups and drops (DRIVER-001 Phase 10).
 * Left: trips that need a driver. Right: one box per driver. Dropping a card assigns,
 * moves or removes the driver; the database has the last word (DBL-0256).
 */
import { useState, type DragEvent, type ReactNode } from 'react'
import type { DriverDutyLog, DriverEmployee, DriverTrip } from '../../lib/api/driverTrips'
import {
  MAX_OPEN_TRIPS, canMoveTrip, groupOf, isReadyDrop, moveBlocked, openTripCount, pickupNote, type PickupLeg,
} from '../../lib/driverBoard'
import { isTripUnderway } from '../../lib/driverTripStatus'
import { formatIst, tripLabel } from '../../lib/driverTripUi'
import { parseLocationDetails } from '../../lib/locationParser'

type Column = { code: string; name: string }

export default function DriverBoard(props: {
  /** Trips to show (filters applied). */
  trips: DriverTrip[]
  /** Every open trip of the drivers, whatever the filters, for the 2-trip count. */
  openTrips: DriverTrip[]
  drivers: DriverEmployee[]
  leftTitle: string
  pickupLegs: PickupLeg[]
  duty: Map<string, DriverDutyLog>
  pings: Record<number, { lat: number; lng: number; at: string }>
  savingId: number | null
  statusChip: (t: DriverTrip) => ReactNode
  typeBadge: (t: DriverTrip) => ReactNode
  driverSelect: (t: DriverTrip) => ReactNode
  onOpen: (id: number) => void
  onMove: (t: DriverTrip, code: string) => void
  onBlocked: (message: string) => void
}) {
  const { trips, openTrips, drivers, duty, pings } = props
  const [dragged, setDragged] = useState<DriverTrip | null>(null)
  const [over, setOver] = useState<string | null>(null)

  const blocked = (t: DriverTrip, col: Column) => moveBlocked(t, col.code, openTripCount(openTrips, col.code), col.name)

  // Drivers who left Employee Master can still hold a trip; show them so it can be moved.
  const known = new Set(drivers.map((d) => d.employee_code))
  const extra = new Map<string, string>()
  for (const t of trips) if (t.driver_employee_code && !known.has(t.driver_employee_code)) extra.set(t.driver_employee_code, t.driver_name ?? t.driver_employee_code)
  const columns: Column[] = [
    ...drivers.map((d) => ({ code: d.employee_code, name: d.employee_name })),
    ...Array.from(extra, ([code, name]) => ({ code, name })),
  ]

  const dropProps = (col: Column) => ({
    onDragOver: (e: DragEvent) => {
      if (!dragged) return
      e.preventDefault()
      // Always a valid drop, so a refusal can say why.
      e.dataTransfer.dropEffect = 'move'
      if (over !== col.code) setOver(col.code)
    },
    onDragLeave: (e: DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver((c) => (c === col.code ? null : c))
    },
    onDrop: (e: DragEvent) => {
      e.preventDefault()
      setOver(null)
      if (!dragged) return
      const why = blocked(dragged, col)
      if (!why) props.onMove(dragged, col.code)
      else if (why !== 'Already here') props.onBlocked(why)
      setDragged(null)
    },
  })

  const frame = (col: Column) => {
    const why = dragged ? blocked(dragged, col) : null
    const target = dragged && over === col.code
    return {
      border: `2px ${dragged && !why ? 'dashed' : 'solid'} ${dragged && !why ? '#16a34a' : target && why !== 'Already here' ? '#dc2626' : '#cbd5e1'}`,
      background: target && !why ? '#dcfce7' : '#f8fafc',
      opacity: dragged && why && why !== 'Already here' ? 0.55 : 1,
    }
  }

  const card = (t: DriverTrip) => {
    const ready = isReadyDrop(t)
    const done = groupOf(t) === 'done'
    const movable = canMoveTrip(t) && props.savingId === null
    return (
      <div key={t.id} data-trip={t.id} data-ready={ready || undefined} draggable={movable}
        onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(t.id)); setDragged(t) }}
        onDragEnd={() => { setDragged(null); setOver(null) }}
        onClick={() => props.onOpen(t.id)}
        style={{
          background: ready ? '#bbf7d0' : done ? '#f1f5f9' : '#fff', border: `1.5px solid ${ready ? '#16a34a' : '#cbd5e1'}`,
          borderRadius: 10, padding: '0.6rem', cursor: movable ? 'grab' : 'pointer',
          opacity: props.savingId === t.id || dragged?.id === t.id ? 0.5 : 1,
        }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
          <span style={{ fontWeight: 900 }}>{t.reg_number}</span>
          {props.typeBadge(t)}
        </div>
        <div style={{ fontSize: '0.74rem', color: '#334155', marginTop: 2 }}>{t.customer_name || '—'} · {formatIst(done ? t.completed_at ?? t.scheduled_at : t.scheduled_at ?? t.ready_for_drop_at)}</div>
        {t.address && <div style={{ fontSize: '0.72rem', color: '#475569', marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>📍 {parseLocationDetails(t.address).cleanAddress}</div>}
        {ready && (
          <div style={{ fontSize: '0.74rem', fontWeight: 800, color: '#14532d', marginTop: 4 }}>
            Car ready {formatIst(t.ready_for_drop_at)}<br />{pickupNote(t, props.pickupLegs)}
          </div>
        )}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 6, gap: 6 }}>
          {props.statusChip(t)}
          {canMoveTrip(t)
            ? <span onClick={(e) => e.stopPropagation()}>{props.driverSelect(t)}</span>
            : !done && <span title="Pickup is done — the driver is fixed" style={{ fontSize: '0.72rem', color: '#64748b', fontWeight: 700 }}>🔒 Driver fixed</span>}
        </div>
      </div>
    )
  }

  const left = trips
    .filter((t) => !t.driver_employee_code)
    .sort((a, b) => Number(isReadyDrop(b)) - Number(isReadyDrop(a)))
  const leftCol: Column = { code: '', name: 'Unassigned' }

  return (
    <div style={{ display: 'flex', gap: '1rem', alignItems: 'flex-start' }}>
      <section {...dropProps(leftCol)} data-column="" aria-label={props.leftTitle}
        style={{ flex: '0 0 300px', borderRadius: 14, display: 'flex', flexDirection: 'column', maxHeight: 'calc(100vh - 120px)', position: 'sticky', top: 0, ...frame(leftCol) }}>
        <div style={{ padding: '0.7rem 0.9rem', background: '#fff7ed', borderRadius: '12px 12px 0 0', borderBottom: '1px solid #cbd5e1' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontWeight: 900, fontSize: '0.9rem' }}>{props.leftTitle}</span>
            <span style={{ fontSize: '0.76rem', fontWeight: 900, background: '#2563eb', color: '#fff', padding: '0.05rem 0.5rem', borderRadius: 10 }}>{left.length}</span>
          </div>
          <div style={{ fontSize: '0.72rem', color: '#7c2d12', marginTop: 2 }}>Drag a card to a driver. Drag it back here to remove the driver.</div>
        </div>
        <div style={{ flex: 1, overflowY: 'auto', padding: '0.7rem', display: 'flex', flexDirection: 'column', gap: '0.6rem', minHeight: 120 }}>
          {left.length === 0 ? <div style={{ textAlign: 'center', padding: '1.5rem 0.5rem', color: '#64748b', fontSize: '0.8rem' }}>Nothing here</div> : left.map(card)}
        </div>
      </section>

      <div style={{ flex: 1, minWidth: 0, display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: '1rem' }}>
        {columns.map((col) => {
          const legs = trips.filter((t) => t.driver_employee_code === col.code).sort((a, b) => Number(groupOf(a) === 'done') - Number(groupOf(b) === 'done'))
          const doneCount = legs.filter((t) => groupOf(t) === 'done').length
          const open = openTripCount(openTrips, col.code)
          const dutyRow = duty.get(col.code)
          const current = legs.find((t) => groupOf(t) === 'on_road' && isTripUnderway(t.trip_type, t.status))
          const ping = current ? pings[current.id] : undefined
          return (
            <section key={col.code} {...dropProps(col)} data-column={col.code} aria-label={col.name}
              style={{ borderRadius: 14, display: 'flex', flexDirection: 'column', minHeight: 200, ...frame(col) }}>
              <div style={{ padding: '0.6rem 0.8rem', background: '#e2e8f0', borderRadius: '12px 12px 0 0', borderBottom: '1px solid #cbd5e1' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                  <span style={{ fontWeight: 900, fontSize: '0.88rem' }}>{col.name}</span>
                  <span title={`Open trips (at most ${MAX_OPEN_TRIPS} at a time)`}
                    style={{ fontSize: '0.74rem', fontWeight: 900, background: open >= MAX_OPEN_TRIPS ? '#b91c1c' : '#2563eb', color: '#fff', padding: '0.05rem 0.5rem', borderRadius: 10, whiteSpace: 'nowrap' }}>
                    {open}/{MAX_OPEN_TRIPS}{open >= MAX_OPEN_TRIPS ? ' full' : ''}
                  </span>
                </div>
                <div style={{ fontSize: '0.72rem', color: '#475569', marginTop: 3 }}>
                  {dutyRow && !dutyRow.off_duty_at
                    ? <span style={{ color: '#15803d', fontWeight: 800 }}>On duty since {formatIst(dutyRow.on_duty_at)}</span>
                    : dutyRow ? 'Off duty' : 'Not on duty today'}
                  {doneCount > 0 && <span style={{ color: '#166534', fontWeight: 800 }}> · {doneCount} done</span>}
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
              </div>
              <div style={{ flex: 1, padding: '0.6rem', display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
                {legs.length === 0 ? <div style={{ textAlign: 'center', padding: '1.5rem 0.5rem', color: '#64748b', fontSize: '0.8rem' }}>Drop a card here</div> : legs.map(card)}
              </div>
            </section>
          )
        })}
      </div>
    </div>
  )
}
