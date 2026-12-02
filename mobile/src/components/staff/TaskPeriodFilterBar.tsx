import { ScrollView, Text, TouchableOpacity, View } from 'react-native'
import DatePickerField from '../common/DatePickerField'
import {
  TASK_PERIOD_FIELD_LABELS,
  taskPeriodRangeFromPreset,
  type TaskDateRangePreset,
  type TaskPeriodField,
} from '../../lib/taskPeriodFilter'

const PRESETS: Array<{ id: TaskDateRangePreset; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'this-month', label: 'This Month' },
  { id: 'last-month', label: 'Last Month' },
  { id: 'last-7', label: 'Last 7 Days' },
  { id: 'last-30', label: 'Last 30 Days' },
  { id: 'custom', label: 'Custom' },
]

const FIELDS: TaskPeriodField[] = ['created_at', 'updated_at', 'due_at', 'closed_at']

type Props = {
  preset: TaskDateRangePreset
  onPresetChange: (p: TaskDateRangePreset) => void
  customFrom: string
  customTo: string
  onCustomFromChange: (v: string) => void
  onCustomToChange: (v: string) => void
  periodField: TaskPeriodField
  onPeriodFieldChange: (f: TaskPeriodField) => void
}

export function TaskPeriodFilterBar({
  preset,
  onPresetChange,
  customFrom,
  customTo,
  onCustomFromChange,
  onCustomToChange,
  periodField,
  onPeriodFieldChange,
}: Props) {
  const range = taskPeriodRangeFromPreset(preset, customFrom, customTo)
  const rangeHint =
    preset === 'all'
      ? 'Showing all dates'
      : range.from && range.to
        ? `${range.from} → ${range.to} (IST)`
        : 'Set custom dates'

  return (
    <View style={{ gap: 8, marginBottom: 4 }}>
      <Text style={{ fontSize: 11, fontWeight: '800', color: '#64748b', textTransform: 'uppercase' }}>
        Period
      </Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
        {PRESETS.map((p) => {
          const active = preset === p.id
          return (
            <TouchableOpacity
              key={p.id}
              onPress={() => onPresetChange(p.id)}
              style={{
                paddingHorizontal: 12,
                paddingVertical: 7,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: active ? '#2563eb' : '#cbd5e1',
                backgroundColor: active ? '#2563eb' : '#fff',
              }}
            >
              <Text style={{ fontSize: 12, fontWeight: '700', color: active ? '#fff' : '#334155' }}>{p.label}</Text>
            </TouchableOpacity>
          )
        })}
      </ScrollView>
      {preset === 'custom' ? (
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <View style={{ flex: 1 }}>
            <DatePickerField label="From" value={customFrom} onChange={onCustomFromChange} />
          </View>
          <View style={{ flex: 1 }}>
            <DatePickerField label="To" value={customTo} onChange={onCustomToChange} />
          </View>
        </View>
      ) : null}
      <Text style={{ fontSize: 11, fontWeight: '600', color: '#475569' }}>{rangeHint}</Text>
      <Text style={{ fontSize: 11, fontWeight: '800', color: '#64748b', textTransform: 'uppercase', marginTop: 4 }}>
        Filter by
      </Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
        {FIELDS.map((f) => {
          const active = periodField === f
          return (
            <TouchableOpacity
              key={f}
              onPress={() => onPeriodFieldChange(f)}
              style={{
                paddingHorizontal: 10,
                paddingVertical: 6,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: active ? '#0d9488' : '#cbd5e1',
                backgroundColor: active ? '#ccfbf1' : '#fff',
              }}
            >
              <Text style={{ fontSize: 11.5, fontWeight: '700', color: active ? '#0f766e' : '#475569' }}>
                {TASK_PERIOD_FIELD_LABELS[f]}
              </Text>
            </TouchableOpacity>
          )
        })}
      </ScrollView>
    </View>
  )
}