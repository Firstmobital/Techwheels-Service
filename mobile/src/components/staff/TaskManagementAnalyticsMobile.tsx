import { istYmd, parseIst } from '../../lib/ist'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { ActivityIndicator, ScrollView, Text, TextInput, TouchableOpacity, View } from 'react-native'
import {
  defaultTaskAnalyticsRange,
  fetchStaffTaskAnalyticsReport,
  taskAnalyticsDatesFromRange,
  type StaffTaskAnalyticsReport,
} from '../../lib/api/taskAnalytics'

function toDateStr(d: Date): string {
  return istYmd(d)
}

function fmtHours(h: number): string {
  if (!Number.isFinite(h) || h <= 0) return '—'
  if (h < 1) return `${Math.round(h * 60)}m`
  if (h < 48) return `${h.toFixed(1)}h`
  return `${(h / 24).toFixed(1)}d`
}

type AnalyticsMobileProps = {
  periodRange?: { from: string; to: string }
}

export function TaskManagementAnalyticsMobile({ periodRange }: AnalyticsMobileProps = {}) {
  const sharedDates = useMemo(
    () => (periodRange ? taskAnalyticsDatesFromRange(periodRange) : null),
    [periodRange],
  )

  const initial = defaultTaskAnalyticsRange()
  const [fromStr, setFromStr] = useState(toDateStr(initial.from))
  const [toStr, setToStr] = useState(toDateStr(initial.to))
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [report, setReport] = useState<StaffTaskAnalyticsReport | null>(null)

  const effectiveFrom = sharedDates?.from ?? fromStr
  const effectiveTo = sharedDates?.to ?? toStr

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const from = parseIst(effectiveFrom)
      const to = parseIst(`${effectiveTo}T23:59:59`)
      const data = await fetchStaffTaskAnalyticsReport(from, to)
      setReport(data)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load reports')
    } finally {
      setLoading(false)
    }
  }, [effectiveFrom, effectiveTo])

  useEffect(() => {
    void load()
  }, [load])

  const maxDaily = useMemo(() => {
    if (!report) return 0
    return report.daily.reduce((m, d) => Math.max(m, d.completed, d.submitted, d.created), 0)
  }, [report])

  if (loading && !report) {
    return (
      <View style={{ padding: 24, alignItems: 'center' }}>
        <ActivityIndicator color="#2563eb" />
        <Text style={{ marginTop: 8, color: '#64748b' }}>Loading task reports…</Text>
      </View>
    )
  }

  if (error && !report) {
    return (
      <View style={{ margin: 14, padding: 14, backgroundColor: '#fef2f2', borderRadius: 12, borderWidth: 1, borderColor: '#fecaca' }}>
        <Text style={{ color: '#b91c1c', fontWeight: '700' }}>{error}</Text>
      </View>
    )
  }

  if (!report) return null

  return (
    <ScrollView contentContainerStyle={{ padding: 14, gap: 12, paddingBottom: 40 }}>
      <View style={{ backgroundColor: '#fff', borderRadius: 12, padding: 14, borderWidth: 1, borderColor: '#e2e8f0', gap: 10 }}>
        <Text style={{ fontSize: 16, fontWeight: '800', color: '#0f172a' }}>Task Reports</Text>
        <Text style={{ fontSize: 12, color: '#64748b' }}>Daily completions and time taken</Text>
        {periodRange ? (
          <Text style={{ fontSize: 12, color: '#475569', fontWeight: '600' }}>
            Report range: {effectiveFrom} → {effectiveTo}
          </Text>
        ) : (
          <>
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 10, fontWeight: '700', color: '#64748b' }}>FROM</Text>
                <TextInput style={inputStyle} value={fromStr} onChangeText={setFromStr} placeholder="YYYY-MM-DD" />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 10, fontWeight: '700', color: '#64748b' }}>TO</Text>
                <TextInput style={inputStyle} value={toStr} onChangeText={setToStr} placeholder="YYYY-MM-DD" />
              </View>
            </View>
            <TouchableOpacity style={btnPrimary} onPress={() => void load()} disabled={loading}>
              <Text style={{ color: '#fff', fontWeight: '700' }}>{loading ? 'Loading…' : 'Apply'}</Text>
            </TouchableOpacity>
          </>
        )}
      </View>

      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        <Kpi label="Closed" value={String(report.summary.completed)} />
        <Kpi label="Submitted" value={String(report.summary.submitted_for_verify)} />
        <Kpi label="Assigned" value={String(report.summary.created)} />
        <Kpi label="Avg Done" value={fmtHours(report.summary.avg_hours_to_done)} />
        <Kpi label="Avg Close" value={fmtHours(report.summary.avg_hours_to_close)} />
      </View>

      <View style={card}>
        <Text style={h3}>Daily completions (bar)</Text>
        {report.daily.map((row) => {
          const val = row.completed
          const width = maxDaily > 0 ? (val / maxDaily) * 100 : 0
          return (
            <View key={row.day} style={{ marginBottom: 10 }}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 4 }}>
                <Text style={{ fontSize: 11, fontWeight: '700', color: '#334155' }}>{row.label}</Text>
                <Text style={{ fontSize: 11, color: '#64748b' }}>
                  Close {row.completed} · Sub {row.submitted} · New {row.created}
                </Text>
              </View>
              <View style={{ height: 8, backgroundColor: '#f1f5f9', borderRadius: 4, overflow: 'hidden' }}>
                <View style={{ height: '100%', width: `${Math.max(width, 2)}%`, backgroundColor: '#16a34a', borderRadius: 4 }} />
              </View>
            </View>
          )
        })}
      </View>

      <View style={card}>
        <Text style={h3}>Employee completions & turnaround</Text>
        {report.by_employee.map((row) => (
          <View key={row.employee_code} style={{ paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: '#f1f5f9' }}>
            <Text style={{ fontWeight: '800', color: '#0f172a' }}>{row.employee_name}</Text>
            <Text style={{ fontSize: 11, color: '#64748b' }}>
              Closed {row.completed} · Open {row.open_tasks} · Done {fmtHours(row.avg_hours_to_done)} · Close{' '}
              {fmtHours(row.avg_hours_to_close)}
            </Text>
          </View>
        ))}
      </View>

      <View style={card}>
        <Text style={h3}>Recent closures (time taken)</Text>
        {report.recent.map((row) => (
          <View key={row.task_no} style={{ paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: '#f1f5f9' }}>
            <Text style={{ fontSize: 11, color: '#64748b' }}>{row.task_no}</Text>
            <Text style={{ fontWeight: '700', color: '#0f172a' }}>{row.title}</Text>
            <Text style={{ fontSize: 11.5, color: '#475569', marginTop: 2 }}>
              {row.employee_name} · Done in {fmtHours(row.hours_to_done)}
              {row.hours_to_close != null ? ` · Closed in ${fmtHours(row.hours_to_close)}` : ''}
            </Text>
          </View>
        ))}
      </View>
    </ScrollView>
  )
}

function Kpi({ label, value }: { label: string; value: string }) {
  return (
    <View style={{ width: '47%', backgroundColor: '#fff', borderRadius: 10, padding: 10, borderWidth: 1, borderColor: '#e2e8f0' }}>
      <Text style={{ fontSize: 10, fontWeight: '700', color: '#64748b' }}>{label}</Text>
      <Text style={{ fontSize: 18, fontWeight: '800', color: '#0f172a', marginTop: 2 }}>{value}</Text>
    </View>
  )
}

const inputStyle = {
  marginTop: 4,
  borderWidth: 1,
  borderColor: '#cbd5e1',
  borderRadius: 8,
  paddingHorizontal: 10,
  paddingVertical: 8,
  fontSize: 13,
  color: '#0f172a',
  backgroundColor: '#fff',
} as const

const btnPrimary = {
  backgroundColor: '#2563eb',
  borderRadius: 8,
  paddingVertical: 10,
  alignItems: 'center' as const,
}

const card = {
  backgroundColor: '#fff',
  borderRadius: 12,
  padding: 14,
  borderWidth: 1,
  borderColor: '#e2e8f0',
}

const h3 = { fontSize: 14, fontWeight: '800' as const, color: '#0f172a', marginBottom: 10 }