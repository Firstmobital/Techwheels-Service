/**
 * Mic button and player for driver voice notes (DRIVER-001).
 * Uses expo-audio, which only exists in app builds made from DBL-0253 on. Never import
 * this file directly: VoiceNotes.tsx loads it only when the phone's build has it.
 */
import { useEffect, useRef, useState } from 'react'
import { Alert, AppState, Text, TouchableOpacity } from 'react-native'
import {
  AudioQuality,
  IOSOutputFormat,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  useAudioPlayer,
  useAudioPlayerStatus,
  useAudioRecorder,
  type RecordingOptions,
} from 'expo-audio'

const MAX_SECONDS = 180

/** Speech only: small files (about 0.25 MB a minute) that go through on weak signal. */
const SPEECH: RecordingOptions = {
  extension: '.m4a',
  sampleRate: 16000,
  numberOfChannels: 1,
  bitRate: 32000,
  android: { outputFormat: 'mpeg4', audioEncoder: 'aac' },
  ios: { outputFormat: IOSOutputFormat.MPEG4AAC, audioQuality: AudioQuality.MEDIUM },
  web: {},
}

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`

export function VoiceRecorder(props: {
  disabled?: boolean
  onRecordingChange?: (recording: boolean) => void
  onRecorded: (uri: string, seconds: number) => Promise<void>
}) {
  const recorder = useAudioRecorder(SPEECH)
  const [startedAt, setStartedAt] = useState<number | null>(null)
  const [now, setNow] = useState(0)
  const working = useRef(false)
  const recording = startedAt !== null
  const seconds = recording ? Math.max(0, (now - startedAt) / 1000) : 0

  async function start() {
    if (working.current) return
    working.current = true
    try {
      const perm = await requestRecordingPermissionsAsync()
      if (!perm.granted) {
        Alert.alert('Microphone needed', 'Allow the microphone in the phone settings to speak your remark.')
        return
      }
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true })
      await recorder.prepareToRecordAsync()
      recorder.record()
      setNow(Date.now())
      setStartedAt(Date.now())
      props.onRecordingChange?.(true)
    } catch (e) {
      Alert.alert('Could not start recording', e instanceof Error ? e.message : 'Please try again.')
    } finally {
      working.current = false
    }
  }

  async function stop() {
    if (working.current || startedAt === null) return
    working.current = true
    const length = (Date.now() - startedAt) / 1000
    try {
      await recorder.stop()
      await setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true }).catch(() => undefined)
      if (length < 1) return // tapped by mistake
      if (!recorder.uri) throw new Error('No recording was made.')
      await props.onRecorded(recorder.uri, Math.round(length * 10) / 10)
    } catch (e) {
      Alert.alert('Recording was not saved', e instanceof Error ? e.message : 'Please record it again.')
    } finally {
      setStartedAt(null)
      props.onRecordingChange?.(false)
      working.current = false
    }
  }

  const stopRef = useRef(stop)
  useEffect(() => {
    stopRef.current = stop
  })

  useEffect(() => {
    if (startedAt === null) return
    const timer = setInterval(() => {
      setNow(Date.now())
      if (Date.now() - startedAt >= MAX_SECONDS * 1000) void stopRef.current()
    }, 500)
    // A phone call or another app: keep what was said so far.
    const app = AppState.addEventListener('change', (s) => {
      if (s === 'background') void stopRef.current()
    })
    return () => {
      clearInterval(timer)
      app.remove()
    }
  }, [startedAt])

  return (
    <TouchableOpacity
      onPress={() => void (recording ? stop() : start())}
      disabled={props.disabled && !recording}
      accessibilityRole="button"
      accessibilityLabel={recording ? 'Stop recording' : 'Speak your remark'}
      className={`py-4 rounded-xl items-center border ${recording ? 'bg-rose-600 border-rose-600' : 'bg-blue-50 border-blue-300'}`}
    >
      <Text className={`text-base font-bold ${recording ? 'text-white' : 'text-blue-800'}`}>
        {recording ? `⏹ ${clock(seconds)} — tap to finish` : '🎤 Tap and speak'}
      </Text>
    </TouchableOpacity>
  )
}

export function VoicePlayButton({ uri }: { uri: string }) {
  const player = useAudioPlayer({ uri })
  const status = useAudioPlayerStatus(player)
  return (
    <TouchableOpacity
      hitSlop={8}
      accessibilityRole="button"
      accessibilityLabel={status.playing ? 'Pause' : 'Play'}
      onPress={() => {
        if (status.playing) {
          player.pause()
          return
        }
        if (status.didJustFinish || (status.duration > 0 && status.currentTime >= status.duration - 0.1)) void player.seekTo(0)
        player.play()
      }}
      className="w-10 h-10 rounded-full bg-blue-600 items-center justify-center"
    >
      <Text className="text-white text-sm">{status.playing ? '⏸' : '▶'}</Text>
    </TouchableOpacity>
  )
}
