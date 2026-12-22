/** Who takes the vehicle at the workshop: one tap on a name, or type another name. */
import { useEffect, useState } from 'react'
import { Text, TextInput, TouchableOpacity, View } from 'react-native'
import { listHandoverReceivers, type HandoverReceiver } from '../../lib/api/driverTrips'
import { readReceivers, writeReceivers } from '../../lib/driverTripCache'

export type HandoverChoice = { code: string | null; name: string }

const norm = (v: string | null | undefined) => String(v ?? '').trim().toLowerCase()

export function HandoverPicker({ branch, value, onChange, disabled }: {
  branch: string | null
  value: HandoverChoice
  onChange: (choice: HandoverChoice) => void
  disabled?: boolean
}) {
  const [people, setPeople] = useState<HandoverReceiver[]>([])
  const [showAll, setShowAll] = useState(false)

  // The list saved on the phone works without signal; the server's replaces it.
  useEffect(() => {
    let mounted = true
    void (async () => {
      const saved = await readReceivers()
      if (mounted && saved) setPeople((p) => (p.length > 0 ? p : saved))
      const res = await listHandoverReceivers()
      if (!res.data || res.data.length === 0) return
      void writeReceivers(res.data)
      if (mounted) setPeople(res.data)
    })()
    return () => {
      mounted = false
    }
  }, [])

  const here = people.filter((p) => norm(p.location) === norm(branch))
  const shown = showAll || here.length === 0 ? people : here

  return (
    <View>
      <Text className="text-slate-700 text-xs font-bold mb-1.5">Who did you give the vehicle to? *</Text>
      <View className="flex-row flex-wrap gap-2">
        {shown.map((p) => {
          const on = value.code === p.employee_code
          return (
            <TouchableOpacity
              key={p.employee_code}
              disabled={disabled}
              onPress={() => onChange(on ? { code: null, name: '' } : { code: p.employee_code, name: p.employee_name })}
              className={`px-3 py-2 rounded-xl border ${on ? 'bg-blue-600 border-blue-600' : 'bg-white border-slate-300'}`}
            >
              <Text className={`text-xs font-bold ${on ? 'text-white' : 'text-slate-800'}`}>{p.employee_name}</Text>
              <Text className={`text-[10px] ${on ? 'text-blue-100' : 'text-slate-500'}`}>
                {[p.role, shown === here ? null : p.location].filter(Boolean).join(' · ')}
              </Text>
            </TouchableOpacity>
          )
        })}
      </View>
      {here.length > 0 && here.length < people.length ? (
        <TouchableOpacity onPress={() => setShowAll(!showAll)} hitSlop={8} className="mt-2">
          <Text className="text-blue-700 text-xs font-bold">{showAll ? 'Show this workshop only' : 'Show other workshops'}</Text>
        </TouchableOpacity>
      ) : null}
      <TextInput
        value={value.code ? '' : value.name}
        onChangeText={(name) => onChange({ code: null, name })}
        editable={!disabled}
        maxLength={80}
        placeholder="Someone else? Type the name"
        placeholderTextColor="#94a3b8"
        className="bg-white border border-slate-200 rounded-xl px-3 py-2.5 text-slate-900 mt-2"
      />
    </View>
  )
}
