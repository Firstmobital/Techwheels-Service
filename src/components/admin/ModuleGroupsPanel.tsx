/**
 * ModuleGroupsPanel — Admin → Module Groups.
 * Admin names a group and attaches modules to it. The top nav then shows each
 * active group as one dropdown containing its modules (in the order set here).
 */
import { useEffect, useMemo, useState } from 'react'
import { Icon } from '../Icon'
import { GROUPABLE_NAV_ITEMS, NAV_GROUP_ICON_OPTIONS, type NavCatalogItem } from '../../lib/nav/navCatalog'
import {
  createNavModuleGroup,
  deleteNavModuleGroup,
  listNavModuleGroups,
  notifyNavModuleGroupsChanged,
  updateNavModuleGroup,
  type NavModuleGroup,
  type NavModuleGroupInput,
} from '../../lib/api/navModuleGroups'

type Draft = NavModuleGroupInput & { id: number | null }

const EMPTY_DRAFT: Draft = { id: null, name: '', icon: 'grid', sort_order: 0, routes: [], is_active: true }

const itemByRoute = new Map<string, NavCatalogItem>(GROUPABLE_NAV_ITEMS.map((i) => [i.to, i]))

export default function ModuleGroupsPanel({
  onToast,
}: {
  onToast: (msg: string, type?: 'success' | 'error') => void
}) {
  const [groups, setGroups] = useState<NavModuleGroup[]>([])
  const [loading, setLoading] = useState(true)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [saving, setSaving] = useState(false)
  const [moduleSearch, setModuleSearch] = useState('')

  async function reload() {
    setLoading(true)
    setGroups(await listNavModuleGroups())
    setLoading(false)
  }

  useEffect(() => {
    void reload()
  }, [])

  /** route → name of the (other) group that already holds it */
  const routeOwner = useMemo(() => {
    const map = new Map<string, string>()
    for (const g of groups) {
      if (draft?.id === g.id) continue
      for (const r of g.routes) if (!map.has(r)) map.set(r, g.name)
    }
    return map
  }, [groups, draft?.id])

  const availableModules = useMemo(() => {
    const q = moduleSearch.trim().toLowerCase()
    return GROUPABLE_NAV_ITEMS.filter((m) =>
      !draft?.routes.includes(m.to)
      && (!q || m.label.toLowerCase().includes(q) || m.to.toLowerCase().includes(q)),
    )
  }, [moduleSearch, draft?.routes])

  function startNew() {
    const nextOrder = groups.length ? Math.max(...groups.map((g) => g.sort_order)) + 1 : 1
    setDraft({ ...EMPTY_DRAFT, sort_order: nextOrder })
    setModuleSearch('')
  }

  function startEdit(g: NavModuleGroup) {
    setDraft({ id: g.id, name: g.name, icon: g.icon, sort_order: g.sort_order, routes: [...g.routes], is_active: g.is_active })
    setModuleSearch('')
  }

  function addRoute(route: string) {
    setDraft((d) => (d ? { ...d, routes: [...d.routes, route] } : d))
  }

  function removeRoute(route: string) {
    setDraft((d) => (d ? { ...d, routes: d.routes.filter((r) => r !== route) } : d))
  }

  function moveRoute(index: number, delta: -1 | 1) {
    setDraft((d) => {
      if (!d) return d
      const next = [...d.routes]
      const target = index + delta
      if (target < 0 || target >= next.length) return d
      ;[next[index], next[target]] = [next[target], next[index]]
      return { ...d, routes: next }
    })
  }

  async function save() {
    if (!draft) return
    const name = draft.name.trim()
    if (!name) { onToast('Group name is required', 'error'); return }
    if (groups.some((g) => g.id !== draft.id && g.name.trim().toLowerCase() === name.toLowerCase())) {
      onToast('A group with this name already exists', 'error')
      return
    }
    if (draft.routes.length === 0) { onToast('Attach at least one module', 'error'); return }

    setSaving(true)
    try {
      const input: NavModuleGroupInput = {
        name,
        icon: draft.icon,
        sort_order: Number(draft.sort_order) || 0,
        routes: draft.routes,
        is_active: draft.is_active,
      }
      // A module lives in one group only: take moved modules out of their old group.
      for (const g of groups) {
        if (g.id === draft.id) continue
        const remaining = g.routes.filter((r) => !draft.routes.includes(r))
        if (remaining.length !== g.routes.length) {
          await updateNavModuleGroup(g.id, { name: g.name, icon: g.icon, sort_order: g.sort_order, routes: remaining, is_active: g.is_active })
        }
      }
      if (draft.id == null) await createNavModuleGroup(input)
      else await updateNavModuleGroup(draft.id, input)
      onToast(draft.id == null ? `Group "${name}" created` : `Group "${name}" saved`)
      setDraft(null)
      await reload()
      notifyNavModuleGroupsChanged()
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save group', 'error')
    } finally {
      setSaving(false)
    }
  }

  async function remove(g: NavModuleGroup) {
    if (!window.confirm(`Delete group "${g.name}"? Its modules will go back to the normal nav.`)) return
    try {
      await deleteNavModuleGroup(g.id)
      onToast(`Group "${g.name}" deleted`)
      if (draft?.id === g.id) setDraft(null)
      await reload()
      notifyNavModuleGroupsChanged()
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to delete group', 'error')
    }
  }

  async function toggleActive(g: NavModuleGroup) {
    try {
      await updateNavModuleGroup(g.id, { name: g.name, icon: g.icon, sort_order: g.sort_order, routes: g.routes, is_active: !g.is_active })
      await reload()
      notifyNavModuleGroupsChanged()
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to update group', 'error')
    }
  }

  return (
    <div>
      <div className="toolbar">
        <span className="badge badge--active">Groups: {groups.length}</span>
        <span className="badge badge--muted">
          Grouped modules: {new Set(groups.flatMap((g) => g.routes)).size} / {GROUPABLE_NAV_ITEMS.length}
        </span>
        <button className="btn btn--primary" style={{ marginLeft: 'auto' }} onClick={startNew} disabled={saving}>
          <Icon name="plus" size={16} strokeWidth={2} /> New group
        </button>
      </div>

      <div className="note" style={{ marginBottom: 12 }}>
        <span className="ic"><Icon name="grid" size={17} strokeWidth={1.9} /></span>
        <div>
          Each active group appears in the top navigation as one dropdown with the modules attached to it.
          Users only see modules they have permission for; a group with none of them is hidden.
          Modules not in any group stay as normal nav buttons.
        </div>
      </div>

      {draft && (
        <div className="card" style={{ marginBottom: 14 }}>
          <div className="card__head" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Icon name={draft.icon} size={17} strokeWidth={1.8} />
            <b>{draft.id == null ? 'New group' : `Edit group: ${draft.name || '—'}`}</b>
          </div>
          <div className="card__body" style={{ display: 'grid', gap: 14 }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(200px, 2fr) minmax(140px, 1fr) 110px auto', gap: 12, alignItems: 'end' }}>
              <label className="field field--no-gap">
                <span className="label">Group name</span>
                <input
                  className="inp"
                  placeholder="e.g. Service, Bodyshop, CRM"
                  value={draft.name}
                  maxLength={40}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  autoFocus
                />
              </label>
              <label className="field field--no-gap">
                <span className="label">Icon</span>
                <select className="sel" value={draft.icon} onChange={(e) => setDraft({ ...draft, icon: e.target.value })}>
                  {NAV_GROUP_ICON_OPTIONS.map((ic) => <option key={ic} value={ic}>{ic}</option>)}
                </select>
              </label>
              <label className="field field--no-gap">
                <span className="label">Order</span>
                <input
                  className="inp"
                  type="number"
                  value={draft.sort_order}
                  onChange={(e) => setDraft({ ...draft, sort_order: Number(e.target.value) })}
                />
              </label>
              <label className="switch" style={{ paddingBottom: 8 }}>
                <input type="checkbox" checked={draft.is_active} onChange={(e) => setDraft({ ...draft, is_active: e.target.checked })} />
                <span className="track" />
                Active
              </label>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 14 }}>
              <div>
                <div className="toolbar__label" style={{ marginBottom: 6 }}>
                  Modules in this group ({draft.routes.length}) — dropdown order
                </div>
                <div style={{ border: '1px solid var(--border)', borderRadius: 10, minHeight: 120, padding: 6 }}>
                  {draft.routes.length === 0 && (
                    <div style={{ color: 'var(--faint)', padding: '28px 8px', textAlign: 'center', fontSize: 13 }}>
                      Pick modules from the list on the right
                    </div>
                  )}
                  {draft.routes.map((route, idx) => {
                    const m = itemByRoute.get(route)
                    return (
                      <div key={route} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 6px', borderRadius: 8 }}>
                        <span style={{ color: 'var(--faint)', fontFamily: 'var(--mono)', width: 18 }}>{idx + 1}</span>
                        <Icon name={m?.icon ?? 'grid'} size={16} strokeWidth={1.8} />
                        <span style={{ flex: 1, fontWeight: 600 }}>{m?.label ?? route}</span>
                        <button className="tbtn tbtn--compact" title="Move up" disabled={idx === 0} onClick={() => moveRoute(idx, -1)}>↑</button>
                        <button className="tbtn tbtn--compact" title="Move down" disabled={idx === draft.routes.length - 1} onClick={() => moveRoute(idx, 1)}>↓</button>
                        <button className="tbtn tbtn--compact tbtn--danger" title="Remove" onClick={() => removeRoute(route)}>
                          <Icon name="x" size={13} strokeWidth={2.2} />
                        </button>
                      </div>
                    )
                  })}
                </div>
              </div>

              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                  <span className="toolbar__label">Available modules</span>
                  <span className="inp-wrap" style={{ marginLeft: 'auto', maxWidth: 220 }}>
                    <span className="icon-l"><Icon name="search" size={15} strokeWidth={1.7} /></span>
                    <input className="inp" placeholder="Search module..." value={moduleSearch} onChange={(e) => setModuleSearch(e.target.value)} />
                  </span>
                </div>
                <div style={{ border: '1px solid var(--border)', borderRadius: 10, maxHeight: 320, overflowY: 'auto', padding: 6 }}>
                  {availableModules.map((m) => {
                    const owner = routeOwner.get(m.to)
                    return (
                      <button
                        key={m.to}
                        type="button"
                        className="menu__item"
                        style={{ width: '100%' }}
                        onClick={() => addRoute(m.to)}
                        title={owner ? `Currently in "${owner}" — adding here moves it` : 'Add to group'}
                      >
                        <span className="ic"><Icon name={m.icon} size={16} strokeWidth={1.8} /></span>
                        <span style={{ flex: 1, textAlign: 'left' }}>{m.label}</span>
                        {owner && <span className="badge badge--muted" style={{ fontSize: 11 }}>in {owner}</span>}
                        <Icon name="plus" size={14} strokeWidth={2} />
                      </button>
                    )
                  })}
                  {availableModules.length === 0 && (
                    <div style={{ color: 'var(--faint)', padding: '20px 8px', textAlign: 'center', fontSize: 13 }}>No modules left</div>
                  )}
                </div>
              </div>
            </div>

            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button className="btn btn--ghost" onClick={() => setDraft(null)} disabled={saving}>Cancel</button>
              <button className="btn btn--primary" onClick={() => void save()} disabled={saving}>
                {saving ? 'Saving…' : draft.id == null ? 'Create group' : 'Save group'}
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="card">
        <div className="tbl-wrap scroll tbl-wrap--pane">
          <table className="tbl">
            <thead>
              <tr>
                <th style={{ width: 60 }}>Order</th>
                <th>Group</th>
                <th>Modules</th>
                <th>Status</th>
                <th style={{ textAlign: 'right' }}>Action</th>
              </tr>
            </thead>
            <tbody>
              {groups.map((g) => (
                <tr key={g.id}>
                  <td style={{ color: 'var(--faint)', fontFamily: 'var(--mono)' }}>{g.sort_order}</td>
                  <td>
                    <div className="modtag">
                      <span className="mi"><Icon name={g.icon} size={16} strokeWidth={1.7} /></span>
                      <span className="ml"><b>{g.name}</b></span>
                    </div>
                  </td>
                  <td style={{ whiteSpace: 'normal', maxWidth: 480 }}>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                      {g.routes.map((r) => (
                        <span key={r} className="badge badge--muted">{itemByRoute.get(r)?.label ?? r}</span>
                      ))}
                    </div>
                  </td>
                  <td><span className={`badge badge--${g.is_active ? 'active' : 'muted'}`}>{g.is_active ? 'Active' : 'Inactive'}</span></td>
                  <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                    <button className="tbtn" onClick={() => startEdit(g)}>Edit</button>{' '}
                    <button className="tbtn" onClick={() => void toggleActive(g)}>{g.is_active ? 'Disable' : 'Enable'}</button>{' '}
                    <button className="tbtn tbtn--danger" onClick={() => void remove(g)}>Delete</button>
                  </td>
                </tr>
              ))}
              {!loading && groups.length === 0 && (
                <tr>
                  <td colSpan={5} style={{ textAlign: 'center', padding: '40px 4px', color: 'var(--faint)' }}>
                    No groups yet — click "New group" to create one
                  </td>
                </tr>
              )}
              {loading && (
                <tr>
                  <td colSpan={5} style={{ textAlign: 'center', padding: '40px 4px', color: 'var(--faint)' }}>Loading…</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}
