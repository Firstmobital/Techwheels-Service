/**
 * Spoken remarks of a trip (DRIVER-001): what is recorded, what was understood, and
 * the mic. App builds without the audio module show the notes but not the mic.
 */
import { requireOptionalNativeModule } from 'expo'
import { Platform, Text, TouchableOpacity, View } from 'react-native'
import type { DriverTripVoiceNote } from '../../lib/api/driverTrips'
import { outboxFileUri } from '../../lib/driverTripOutbox'
import type { OutboxVoiceItem } from '../../lib/driverTripOutboxCore'

const audio: typeof import('./VoiceRecorder') | null =
  Platform.OS !== 'web' && requireOptionalNativeModule('ExpoAudio') ? require('./VoiceRecorder') : null

export function VoiceNoteRecorder(props: {
  disabled?: boolean
  onRecordingChange?: (recording: boolean) => void
  onRecorded: (uri: string, seconds: number) => Promise<void>
}) {
  if (!audio) {
    return (
      <Text className="text-slate-500 text-[11px]">
        🎤 To speak your remark, install the latest app version. Until then use the mic key on your keyboard.
      </Text>
    )
  }
  return <audio.VoiceRecorder {...props} />
}

function NoteRow(props: { uri: string | null; seconds: number | null; children: React.ReactNode }) {
  return (
    <View className="flex-row items-center gap-3 mt-2 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5">
      {audio && props.uri ? <audio.VoicePlayButton uri={props.uri} /> : <Text className="text-lg">🎤</Text>}
      <View className="flex-1">
        {props.children}
        {props.seconds ? <Text className="text-slate-400 text-[10px] mt-0.5">{Math.round(props.seconds)} sec</Text> : null}
      </View>
    </View>
  )
}

export function VoiceNoteList(props: {
  notes: DriverTripVoiceNote[]
  queued: OutboxVoiceItem[]
  onRetry: (noteId: number) => void
}) {
  return (
    <View>
      {props.notes.map((n) => (
        <NoteRow key={n.id} uri={n.url ?? null} seconds={n.duration_seconds}>
          {n.transcript_status === 'done' ? (
            <Text className="text-slate-900 text-sm">{n.transcript || 'No words were heard. The recording is saved.'}</Text>
          ) : n.transcript_status === 'failed' ? (
            <TouchableOpacity onPress={() => props.onRetry(n.id)}>
              <Text className="text-amber-800 text-xs">Recording saved, but it could not be written as text. Tap to try again.</Text>
            </TouchableOpacity>
          ) : (
            <Text className="text-slate-500 text-xs">Recording saved ✓ Writing the text…</Text>
          )}
        </NoteRow>
      ))}
      {props.queued.map((q) => (
        <NoteRow key={q.id} uri={outboxFileUri(q.uri)} seconds={q.durationSeconds}>
          <Text className="text-slate-600 text-xs">Saved on this phone. The text comes once it is sent.</Text>
        </NoteRow>
      ))}
    </View>
  )
}
