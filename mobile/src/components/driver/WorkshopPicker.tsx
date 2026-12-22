/** Which workshop the car is going to: one tap. The booking's workshop is chosen to begin with. */
import { useEffect, useState } from 'react'
import { Text, TouchableOpacity, View } from 'react-native'
import { listDriverWorkshops, type DriverWorkshop } from '../../lib/api/driverPay'
import { readWorkshops, writeWorkshops } from '../../lib/driverTripCache'

const norm = (v: string | null | undefined) => String(v ?? '').trim().toLowerCase()

export function WorkshopPicker({ branch, value, onChange, disabled }: {
  branch: string | null
  value: number | null
  onChange: (id: number) => void
  disabled?: boolean
}) {
  const [workshops, setWorkshops] = useState<DriverWorkshop[]>([])

  // The list saved on the phone works without signal; the server's replaces it.
  useEffect(() => {
    let mounted = true
    void (async () => {
      const saved = await readWorkshops()
      if (mounted && saved) setWorkshops((w) => (w.length > 0 ? w : saved))
      const res = await listDriverWorkshops()
      if (!res.data) return
      void writeWorkshops(res.data)
      if (mounted) setWorkshops(res.data)
    })()
    return () => {
      mounted = false
    }
  }, [])

  const first = workshops.find((w) => norm(w.branch) === norm(branch))
  useEffect(() => {
    if (value === null && first) onChange(first.id)
  }, [value, first, onChange])

  if (workshops.length === 0) return null
  return (
    <View className="mb-3">
      <Text className="text-slate-700 text-xs font-bold mb-1.5">Taking the car to which workshop? *</Text>
      <View className="flex-row flex-wrap gap-2">
        {workshops.map((w) => {
          const on = value === w.id
          return (
            <TouchableOpacity
              key={w.id}
              disabled={disabled}
              onPress={() => onChange(w.id)}
              accessibilityRole="radio"
              accessibilityState={{ selected: on }}
              className={`px-4 py-2.5 rounded-xl border ${on ? 'bg-blue-600 border-blue-600' : 'bg-white border-slate-300'}`}
            >
              <Text className={`text-sm font-bold ${on ? 'text-white' : 'text-slate-800'}`}>{w.name}</Text>
            </TouchableOpacity>
          )
        })}
      </View>
    </View>
  )
}
