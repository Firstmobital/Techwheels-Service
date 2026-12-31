/**
 * Car photos on the estimate screen, when staff make the estimate themselves (DBL-0392: they moved here from step 1).
 * With the AI estimate its own photos are enough, so this is not shown there.
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { ActivityIndicator, Alert, StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import { getMinReceivePhotos, listIntakePhotoNames, loadReceiveCard, uploadIntakePhoto, type ReceiveCard } from '../../lib/api/bodyshopSteps'
import { INTAKE_SLOTS, intakeSlotsDone } from '../../lib/bodyshopSteps/appSteps'
import { takePhoto } from '../../lib/pickPaper'
import { C, Section, U } from './ui'

export function CarPhotosSection({ cardId, done, onChanged }: { cardId: number; done: boolean; onChanged: () => Promise<void> }) {
  const [card, setCard] = useState<ReceiveCard | null>(null)
  const [names, setNames] = useState<string[]>([])
  const [min, setMin] = useState(8)
  const [busy, setBusy] = useState<string | null>(null)
  const slots = useMemo(() => intakeSlotsDone(names), [names])

  const load = useCallback(async () => {
    try {
      const k = await loadReceiveCard(cardId)
      const [n, m] = await Promise.all([listIntakePhotoNames(k), getMinReceivePhotos()])
      setCard(k)
      setNames(n)
      setMin(m)
    } catch (e) {
      Alert.alert('Car photos', e instanceof Error ? e.message : 'Could not load the car photos.')
    }
  }, [cardId])
  useEffect(() => { void load() }, [load])

  const shoot = async (slot: string) => {
    if (!card) return
    const photo = await takePhoto()
    if (!photo) return
    setBusy(slot)
    try {
      await uploadIntakePhoto(card, slot, photo)
      await load()
      await onChanged()
    } catch (e) {
      Alert.alert('Photo not saved', e instanceof Error ? e.message : 'Please try again.')
    } finally {
      setBusy(null)
    }
  }

  return (
    <Section title={`${done ? '✓ ' : ''}Car photos`} right={`${names.length} of ${min}`}>
      <View style={S.slots}>
        {INTAKE_SLOTS.map((s) => {
          const ok = slots.has(s.id)
          return (
            <TouchableOpacity key={s.id} style={[S.slot, ok && S.slotDone]} disabled={!card || busy !== null} onPress={() => void shoot(s.id)}
              accessibilityRole="button" accessibilityLabel={`${s.label} photo${ok ? ', taken' : ''}`}>
              {busy === s.id ? <ActivityIndicator color={C.primary} /> : <Text style={[S.slotText, ok && { color: C.ok, fontWeight: '700' }]}>{ok ? `✓ ${s.label}` : `+ ${s.label}`}</Text>}
            </TouchableOpacity>
          )
        })}
      </View>
      {names.length > slots.size ? <Text style={U.hint}>{names.length - slots.size} more photo(s) saved from the web.</Text> : null}
    </Section>
  )
}

const S = StyleSheet.create({
  slots: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  slot: { width: '48%', minHeight: 52, borderRadius: 10, borderWidth: 1, borderStyle: 'dashed', borderColor: '#9CA3AF', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 8 },
  slotDone: { borderStyle: 'solid', borderColor: '#A7D3B5', backgroundColor: C.okBg },
  slotText: { fontSize: 15, color: C.text2 },
})
