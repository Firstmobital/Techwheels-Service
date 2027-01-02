/** Inputs of the "Receive the car" screen: one field, choice buttons, a list to pick from, the time and one paper. */
import { useState, type ReactNode } from 'react'
import { Alert, FlatList, Linking, Modal, Platform, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import DateTimePicker, { DateTimePickerAndroid } from '@react-native-community/datetimepicker'
import DatePickerField from '../../common/DatePickerField'
import { differText, INDIAN_STATES, showDate, wrongText, type PaperResult, type ReceiveDetails, type ReceiveDoc, type ReceiveField } from '../../../lib/bodyshopSteps/receiveCar'
import { paperUrl } from '../../../lib/api/bodyshopSteps'
import type { PaperStatus } from '../../../lib/bodyshopSteps/receivePapers'
import { C, U } from '../ui'

export function Label({ text, optional }: { text: string; optional?: boolean }) {
  return <Text style={S.label}>{text}{optional ? <Text style={U.hint}> (if known)</Text> : <Text style={{ color: C.late }}> *</Text>}</Text>
}

export function Choices({ label, options, value, optional, disabled, hint, onPick }: {
  label: string; options: readonly { value: string; label: string }[]; value: string | string[]; optional?: boolean; disabled?: boolean; hint?: string; onPick: (v: string) => void
}) {
  return (
    <View style={S.field}>
      <Label text={label} optional={optional} />
      <View style={S.chips}>
        {options.map((o) => {
          const on = Array.isArray(value) ? value.includes(o.value) : value === o.value
          return (
            <TouchableOpacity key={o.value} disabled={disabled} onPress={() => { if (Array.isArray(value) || !on) onPick(o.value) }} style={[S.chip, on && S.chipOn, disabled && { opacity: 0.6 }]}
              accessibilityRole="button" accessibilityLabel={`${label} ${o.label}`} accessibilityState={{ selected: on, disabled }}>
              <Text style={[S.chipText, on && S.chipTextOn]}>{o.label}</Text>
            </TouchableOpacity>
          )
        })}
      </View>
      {hint ? <Text style={U.hint}>{hint}</Text> : null}
    </View>
  )
}

export function PickOne({ label, value, options, onPick }: { label: string; value: string; options: readonly string[]; onPick: (v: string) => void }) {
  const [open, setOpen] = useState(false)
  return (
    <View style={S.field}>
      <Label text={label} />
      <TouchableOpacity style={S.input} onPress={() => setOpen(true)} accessibilityRole="button" accessibilityLabel={`${label}: ${value || 'choose'}`}>
        <Text style={{ fontSize: 16, color: value ? C.ink : C.text3 }}>{value || 'Choose…'}</Text>
      </TouchableOpacity>
      <Modal visible={open} animationType="slide" onRequestClose={() => setOpen(false)}>
        <SafeAreaView style={{ flex: 1, backgroundColor: '#fff' }}>
          <View style={S.pickHead}>
            <Text style={U.topTitle}>{label}</Text>
            <TouchableOpacity onPress={() => setOpen(false)} accessibilityRole="button" style={S.pickClose}><Text style={S.link}>Close</Text></TouchableOpacity>
          </View>
          <FlatList data={options} keyExtractor={(x) => x} renderItem={({ item }) => (
            <TouchableOpacity style={S.pickRow} onPress={() => { setOpen(false); onPick(item) }} accessibilityRole="button">
              <Text style={{ fontSize: 16, color: C.ink, fontWeight: item === value ? '700' : '400' }}>{item === value ? '✓ ' : ''}{item}</Text>
            </TouchableOpacity>
          )} />
        </SafeAreaView>
      </Modal>
    </View>
  )
}

const two = (n: number) => String(n).padStart(2, '0')
/** "18:45" → "6:45 pm" */
function showTime(v: string): string {
  const m = /^(\d\d):(\d\d)$/.exec(v)
  return m ? `${Number(m[1]) % 12 || 12}:${m[2]} ${Number(m[1]) < 12 ? 'am' : 'pm'}` : v
}
export function TimeInput({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [draft, setDraft] = useState<Date | null>(null)
  const start = () => {
    const d = new Date()
    const m = /^(\d\d):(\d\d)$/.exec(value)
    d.setHours(m ? Number(m[1]) : 12, m ? Number(m[2]) : 0, 0, 0)
    return d
  }
  const take = (d: Date) => onChange(`${two(d.getHours())}:${two(d.getMinutes())}`)
  if (Platform.OS === 'web') {
    return <TextInput style={S.input} value={value} onChangeText={onChange} placeholder="18:45" placeholderTextColor={C.text3} accessibilityLabel="Time" />
  }
  return (
    <>
      <TouchableOpacity style={S.input} accessibilityRole="button" accessibilityLabel={`Time: ${value ? showTime(value) : 'choose'}`}
        onPress={() => {
          if (Platform.OS === 'android') DateTimePickerAndroid.open({ mode: 'time', value: start(), onChange: (e, d) => { if (e.type === 'set' && d) take(d) } })
          else setDraft(start())
        }}>
        <Text style={{ fontSize: 16, color: value ? C.ink : C.text3 }}>{value ? showTime(value) : 'Choose the time'}</Text>
      </TouchableOpacity>
      {draft ? (
        <View>
          <DateTimePicker mode="time" display="spinner" value={draft} onChange={(_e, d) => { if (d) setDraft(d) }} />
          <TouchableOpacity style={S.small} accessibilityRole="button" onPress={() => { take(draft); setDraft(null) }}><Text style={S.smallText}>Use this time</Text></TouchableOpacity>
        </View>
      ) : null}
    </>
  )
}

export function FieldInput({ field: f, value, left, seen, onChange, onLeave, below }: {
  field: ReceiveField; value: string | string[] | undefined; left: boolean; seen: boolean; onChange: (v: string | string[]) => void; onLeave: () => void; below?: ReactNode
}) {
  const v = typeof value === 'string' ? value : ''
  if (f.kind === 'choice') return <Choices label={f.label} options={f.options ?? []} value={v} optional={f.optional} onPick={onChange} />
  if (f.kind === 'many') {
    const list = Array.isArray(value) ? value : []
    return <Choices label={f.label} options={f.options ?? []} value={list} hint={f.hint} onPick={(x) => onChange(list.includes(x) ? list.filter((y) => y !== x) : [...list, x])} />
  }
  if (f.key === 'accident_state') return <PickOne label={f.label} value={v} options={INDIAN_STATES} onPick={onChange} />
  const isDate = f.kind === 'date' || f.kind === 'past_date'
  const bad = left && seen && !!v // told only once the database has seen the answer
  const numeric = f.kind === 'mobile' || f.kind === 'digits'
  return (
    <View style={S.field}>
      <Label text={f.label} optional={f.optional} />
      {isDate ? <DatePickerField value={v} placeholder="Choose the date" onChange={onChange} />
        : f.kind === 'time' ? <TimeInput value={v} onChange={onChange} />
          : (
            <TextInput
              style={[S.input, f.kind === 'area' && S.area, bad ? { borderColor: C.late } : null]}
              value={v}
              onChangeText={onChange}
              onBlur={onLeave}
              multiline={f.kind === 'area'}
              keyboardType={numeric ? 'number-pad' : f.kind === 'email' ? 'email-address' : 'default'}
              autoCapitalize={f.upper ? 'characters' : f.kind === 'email' ? 'none' : 'sentences'}
              autoCorrect={f.kind === 'area'}
              placeholder={f.kind === 'area' ? 'Press the mic, or type here in English' : f.hint}
              placeholderTextColor={C.text3}
              accessibilityLabel={f.label}
            />
          )}
      {isDate && v ? <Text style={U.hint}>{showDate(v)}</Text> : null}
      {below}
      {bad ? <Text style={S.wrong}>{wrongText(f)}</Text> : null}
    </View>
  )
}

function PaperLink({ text, label, disabled, onPress }: { text: string; label: string; disabled?: boolean; onPress: () => void }) {
  return <TouchableOpacity onPress={onPress} disabled={disabled} accessibilityRole="button" accessibilityLabel={label} style={S.pickClose}><Text style={S.link}>{text}</Text></TouchableOpacity>
}

/** Reading a licence or PAN card photo: under way, failed, or what came out. */
export type PaperState = 'reading' | { error: string } | PaperResult

export function PaperRow({ doc, status, busy, disabled, onPhoto, onFile, onApprove, read, onRead, onUse }: {
  doc: ReceiveDoc; status: PaperStatus; busy: boolean; disabled: boolean; onPhoto: () => void; onFile: () => void; onApprove: () => void
  read?: PaperState; onRead?: () => void; onUse: (patch: ReceiveDetails) => void
}) {
  const [change, setChange] = useState(false)
  const go = (f: () => void) => { setChange(false); f() }
  const { file, kind } = status
  const there = (kind === 'checked' || kind === 'waiting') && !change
  const view = () => {
    if (file) void paperUrl(file).then((u) => Linking.openURL(u)).catch((e: unknown) => Alert.alert('Not opened', e instanceof Error ? e.message : 'Please try again.'))
  }
  return (
    <View style={S.paperBox}>
    <View style={S.paper}>
      <Text style={S.paperName}>{doc.label}{doc.needed ? <Text style={{ color: C.late }}> *</Text> : null}</Text>
      {busy ? <Text style={U.hint}>Saving…</Text> : there ? (
        kind === 'checked' ? <Text style={S.saved}>{status.text}</Text> : null
      ) : (
        <View style={S.paperBtns}>
          <TouchableOpacity style={S.small} disabled={disabled} onPress={() => go(onPhoto)} accessibilityRole="button" accessibilityLabel={`Photo of ${doc.label}`}><Text style={S.smallText}>Photo</Text></TouchableOpacity>
          <TouchableOpacity style={S.small} disabled={disabled} onPress={() => go(onFile)} accessibilityRole="button" accessibilityLabel={`Upload ${doc.label}`}><Text style={S.smallText}>Upload</Text></TouchableOpacity>
        </View>
      )}
    </View>
    {kind === 'waiting' ? <Text style={S.waiting}>{status.text}</Text> : kind === 'rejected' ? <Text style={S.wrong}>{status.text}</Text> : null}
    {!busy && kind !== 'none' ? (
      <View style={S.paperLinks}>
        {file ? <PaperLink text="View" label={`View ${doc.label}`} onPress={view} /> : null}
        {there && onRead && read !== 'reading' ? <PaperLink text="Read" label={`Fill in the details from ${doc.label}`} disabled={disabled} onPress={onRead} /> : null}
        {there ? <PaperLink text="Change" label={`Change ${doc.label}`} disabled={disabled} onPress={() => setChange(true)} /> : null}
        {there && kind === 'waiting' ? <TouchableOpacity style={[S.small, S.chipOn, disabled && { opacity: 0.6 }]} disabled={disabled} onPress={onApprove} accessibilityRole="button" accessibilityLabel={`Approve ${doc.label}`}><Text style={S.chipTextOn}>Approve</Text></TouchableOpacity> : null}
      </View>
    ) : null}
    {!onRead || !read ? null : read === 'reading' ? <Text style={U.hint}>Reading the photo…</Text> : 'error' in read ? <Text style={S.wrong}>{read.error}</Text> : (
      <View style={{ gap: 4 }}>
        {read.text ? <Text style={U.hint}>{read.text}</Text> : null}
        {read.warn ? <Text style={S.wrong}>{read.warn}</Text> : null}
        {Object.keys(read.differ).length ? (
          <>
            <Text style={U.hint}>The photo says something else: {differText(read.differ)}.</Text>
            <TouchableOpacity onPress={() => onUse(read.differ)} disabled={disabled} accessibilityRole="button" style={S.pickClose}><Text style={S.link}>Use what the photo says</Text></TouchableOpacity>
          </>
        ) : null}
      </View>
    )}
    </View>
  )
}

export const S = StyleSheet.create({
  field: { gap: 6 },
  label: { fontSize: 14, fontWeight: '600', color: C.text2 },
  input: { minHeight: 48, borderWidth: 1, borderColor: '#C9CED6', borderRadius: 10, paddingHorizontal: 12, fontSize: 16, color: C.ink, backgroundColor: '#fff', justifyContent: 'center' },
  area: { minHeight: 110, paddingVertical: 10, textAlignVertical: 'top' },
  wrong: { fontSize: 13, color: C.late, fontWeight: '600' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { minHeight: 44, paddingHorizontal: 14, borderRadius: 10, borderWidth: 1, borderColor: '#C9CED6', alignItems: 'center', justifyContent: 'center', backgroundColor: '#fff' },
  chipOn: { backgroundColor: C.primary, borderColor: C.primary },
  chipText: { fontSize: 15, color: C.ink },
  chipTextOn: { color: '#fff', fontWeight: '700' },
  paperBox: { borderTopWidth: 1, borderTopColor: C.divider, paddingTop: 8 },
  paper: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, minHeight: 48 },
  paperName: { fontSize: 15, fontWeight: '600', color: C.ink, flexShrink: 1 },
  paperBtns: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  paperLinks: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 14, paddingBottom: 8 },
  waiting: { fontSize: 13, color: C.warn, fontWeight: '600' },
  saved: { fontSize: 15, color: C.ok, fontWeight: '700' },
  small: { minHeight: 44, paddingHorizontal: 14, borderRadius: 10, borderWidth: 1, borderColor: '#C9CED6', alignItems: 'center', justifyContent: 'center', backgroundColor: '#fff' },
  smallText: { fontSize: 15, fontWeight: '600', color: C.ink },
  link: { fontSize: 15, color: C.primary, fontWeight: '600' },
  pickHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', padding: 16, borderBottomWidth: 1, borderBottomColor: C.border },
  pickClose: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 6 },
  pickRow: { minHeight: 48, justifyContent: 'center', paddingHorizontal: 16, borderBottomWidth: 1, borderBottomColor: C.divider },
})
