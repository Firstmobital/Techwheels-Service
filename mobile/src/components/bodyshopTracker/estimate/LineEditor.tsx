/** Add or change one line of the draft estimate. */
import { useState } from 'react'
import { KeyboardAvoidingView, Modal, Platform, ScrollView, Text, TextInput, View } from 'react-native'
import { ACTION_LABEL, KIND_LABEL, draftToLine, draftTotal, lineToDraft, type EstimateLine, type LineAction, type LineDraft, type LineKind } from '../../../lib/bodyshopSteps/aiEstimate'
import { formatRupees } from '../../../lib/bodyshopSteps/estimateApp'
import { Button, C, Chip, U } from '../ui'

const box = { minHeight: 48, borderWidth: 1, borderColor: C.border, borderRadius: 10, paddingHorizontal: 12, fontSize: 16, color: C.ink, backgroundColor: '#fff' } as const

function Field({ label, value, onChange, numeric, placeholder }: { label: string; value: string; onChange: (t: string) => void; numeric?: boolean; placeholder?: string }) {
  return (
    <View style={{ flex: 1, gap: 4 }}>
      <Text style={U.hint}>{label}</Text>
      <TextInput value={value} onChangeText={onChange} style={[box, { width: '100%' }]} placeholder={placeholder} placeholderTextColor={C.text3}
        keyboardType={numeric ? 'decimal-pad' : 'default'} accessibilityLabel={label} />
    </View>
  )
}

export function LineEditor({ line, saving, onSave, onDelete, onClose }: {
  line: EstimateLine | null
  saving: boolean
  onSave: (l: EstimateLine) => void
  onDelete?: () => void
  onClose: () => void
}) {
  const [d, setD] = useState<LineDraft>(() => lineToDraft(line))
  const [error, setError] = useState<string | null>(null)
  const set = (p: Partial<LineDraft>) => { setError(null); setD((x) => ({ ...x, ...p })) }
  const total = draftTotal(d)

  function save() {
    const r = draftToLine(d, line)
    if ('error' in r) setError(r.error)
    else onSave(r.line)
  }

  return (
    <Modal visible animationType="slide" transparent onRequestClose={onClose}>
      <KeyboardAvoidingView style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.45)' }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View style={{ backgroundColor: C.bg, borderTopLeftRadius: 18, borderTopRightRadius: 18, maxHeight: '92%' }}>
          <ScrollView contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 28 }} keyboardShouldPersistTaps="handled">
            <Text style={U.topTitle}>{line ? 'Change this line' : 'Add a line'}</Text>
            {line?.evidence ? <Text style={U.hint}>Seen in: {line.evidence}</Text> : null}
            {line?.rate_source ? <Text style={U.hint}>Rate from: {line.rate_source}</Text> : null}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              {(Object.keys(KIND_LABEL) as LineKind[]).map((k) => <Chip key={k} label={KIND_LABEL[k]} selected={d.kind === k} onPress={() => set({ kind: k })} />)}
            </View>
            <View style={{ flexDirection: 'row' }}>
              <Field label="What is it?" value={d.description} onChange={(description) => set({ description })} placeholder="e.g. Front bumper" />
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              {(Object.keys(ACTION_LABEL) as LineAction[]).map((a) => (
                <Chip key={a} label={ACTION_LABEL[a]} selected={d.action === a} onPress={() => set({ action: d.action === a ? null : a })} />
              ))}
            </View>
            <View style={{ flexDirection: 'row', gap: 10 }}>
              <Field label={d.kind === 'part' ? 'Part number' : 'Job code'} value={d.code} onChange={(code) => set({ code })} placeholder="If known" />
              <Field label="Quantity" value={d.qty} onChange={(qty) => set({ qty })} numeric />
            </View>
            <View style={{ flexDirection: 'row', gap: 10 }}>
              <Field label="Rate before GST (₹)" value={d.rate} onChange={(rate) => set({ rate })} numeric placeholder="e.g. 4500" />
              <Field label="GST %" value={d.gst} onChange={(gst) => set({ gst })} numeric />
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              <Chip label="Damage seen" selected={d.section === 'visible'} onPress={() => set({ section: 'visible' })} />
              <Chip label="Maybe damaged behind" selected={d.section === 'possible'} onPress={() => set({ section: 'possible' })} />
            </View>
            <Text style={[U.body, { fontWeight: '700' }]}>
              {total ? `With GST ${formatRupees(total)}` : 'No rate yet'}{d.section === 'possible' ? ' · confirm on dismantling' : ''}
            </Text>
            {error ? <Text style={[U.hint, { color: C.late, fontWeight: '600' }]}>{error}</Text> : null}
            <Button kind="primary" label={saving ? 'Saving…' : 'Save line'} disabled={saving} onPress={save} />
            {onDelete ? <Button kind="danger" label="Remove this line" disabled={saving} onPress={onDelete} /> : null}
            <Button label="Cancel" disabled={saving} onPress={onClose} />
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  )
}
