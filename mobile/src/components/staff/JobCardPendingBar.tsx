/** "Job card pending" bar and list for Reception (web twin: src/components/reception). */
import { useCallback, useState } from 'react'
import { FlatList, Modal, Text, TouchableOpacity, View } from 'react-native'
import { useFocusEffect } from 'expo-router'
import { SafeAreaView } from 'react-native-safe-area-context'
import { checkJobCardNow, jobCardStatusText, listJobCardPending, type JobCardPending } from '../../lib/api/jobCardPending'

const REFRESH_MS = 60_000
const CHECKING_REFRESH_MS = 10_000
// Colours are inline: the app theme replaces the amber and slate shades.

export function JobCardPendingBar() {
  const [rows, setRows] = useState<JobCardPending[]>([])
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const [busyId, setBusyId] = useState<number | null>(null)
  const [message, setMessage] = useState<{ id: number; text: string } | null>(null)

  const load = useCallback(async () => {
    const res = await listJobCardPending()
    setError(res.error)
    if (res.data) setRows(res.data)
  }, [])

  const checking = rows.some((r) => r.checking)
  useFocusEffect(useCallback(() => {
    void load()
    const timer = setInterval(() => void load(), checking ? CHECKING_REFRESH_MS : REFRESH_MS)
    return () => clearInterval(timer)
  }, [load, checking]))

  const checkNow = async (id: number) => {
    setBusyId(id)
    setMessage(null)
    const res = await checkJobCardNow(id)
    const problem = res.error ?? res.data
    if (problem) setMessage({ id, text: problem })
    await load()
    setBusyId(null)
  }

  if (rows.length === 0 && !open) return null

  return (
    <>
      <TouchableOpacity
        onPress={() => { setOpen(true); void load() }}
        accessibilityRole="button"
        className="mx-3 mt-2 px-3 py-2.5 rounded-xl border flex-row items-center"
        style={{ backgroundColor: '#fef2f2', borderColor: '#f87171' }}
      >
        <Text className="text-sm font-bold" style={{ color: '#991b1b' }}>📋 Job card pending</Text>
        <View className="ml-2 px-2 py-0.5 rounded-full" style={{ backgroundColor: '#dc2626' }}>
          <Text className="text-xs font-black" style={{ color: '#ffffff' }}>{rows.length}</Text>
        </View>
      </TouchableOpacity>

      <Modal visible={open} animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setOpen(false)}>
        <SafeAreaView style={{ flex: 1, backgroundColor: '#f8fafc' }}>
          <View className="flex-row items-center justify-between p-4">
            <View className="flex-1 pr-3">
              <Text className="text-lg font-bold" style={{ color: '#0f172a' }}>Job card pending</Text>
              <Text className="text-xs mt-0.5" style={{ color: '#64748b' }}>Accident cars where the AI could not open the job card.</Text>
            </View>
            <TouchableOpacity onPress={() => setOpen(false)} hitSlop={12} accessibilityLabel="Close">
              <Text style={{ fontSize: 24, color: '#64748b' }}>✕</Text>
            </TouchableOpacity>
          </View>
          {error ? <Text className="text-xs px-4 pb-2" style={{ color: '#b91c1c' }}>{error}</Text> : null}
          <FlatList
            data={rows}
            keyExtractor={(r) => String(r.reception_entry_id)}
            contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 32 }}
            ListEmptyComponent={error ? null : <Text className="text-sm text-center mt-10" style={{ color: '#64748b' }}>No job card is pending.</Text>}
            renderItem={({ item: r }) => (
              <View className="rounded-xl p-3 mb-2 border" style={{ backgroundColor: '#ffffff', borderColor: '#e2e8f0' }}>
                <Text className="font-black text-base" style={{ color: '#0f172a' }}>{r.reg_number}</Text>
                <Text className="text-xs" style={{ color: '#475569' }}>{[r.model, r.employee, r.sa_name].filter(Boolean).join(' · ')}</Text>
                <Text className="text-[13px] mt-1.5" style={{ color: '#334155' }}><Text className="font-bold">Problem: </Text>{r.reason}</Text>
                <Text className="text-[13px] mt-1.5" style={{ color: '#92400e' }}><Text className="font-bold">What to do: </Text>{r.todo}</Text>
                <Text className="text-[11px] mt-1.5" style={{ color: '#64748b' }}>{jobCardStatusText(r)}</Text>
                {r.can_check && !r.checking ? (
                  <TouchableOpacity
                    onPress={() => void checkNow(r.reception_entry_id)}
                    disabled={busyId !== null}
                    accessibilityRole="button"
                    className="mt-2 rounded-lg items-center py-2.5"
                    style={{ backgroundColor: '#2563eb', opacity: busyId !== null ? 0.6 : 1 }}
                  >
                    <Text className="font-bold text-sm" style={{ color: '#ffffff' }}>{busyId === r.reception_entry_id ? 'Starting…' : 'Fixed, check now'}</Text>
                  </TouchableOpacity>
                ) : null}
                {message?.id === r.reception_entry_id ? <Text className="text-xs mt-1.5" style={{ color: '#b91c1c' }}>{message.text}</Text> : null}
              </View>
            )}
          />
        </SafeAreaView>
      </Modal>
    </>
  )
}
