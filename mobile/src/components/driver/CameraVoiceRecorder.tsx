/**
 * Mic button for Android app builds without expo-audio (DRIVER-001).
 * Every installed build has expo-camera with the microphone permission, so the remark is
 * recorded as a small video and only its sound is written down. The picture is shown while
 * recording, so the driver knows the camera is on. Loaded only by VoiceNotes.tsx.
 */
import { useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Alert, Text, TouchableOpacity, View } from 'react-native'
import { Camera, CameraView } from 'expo-camera'

const MAX_SECONDS = 120
/** The picture is not needed: keep the file small for weak signal. */
const VIDEO_BITRATE = 150_000

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`

export function CameraVoiceRecorder(props: {
  disabled?: boolean
  onRecordingChange?: (recording: boolean) => void
  onRecorded: (uri: string, seconds: number) => Promise<void>
}) {
  const camera = useRef<CameraView>(null)
  const [phase, setPhase] = useState<'idle' | 'starting' | 'recording' | 'saving'>('idle')
  const [seconds, setSeconds] = useState(0)
  const asking = useRef(false)
  const begun = useRef(false)

  async function open() {
    if (asking.current || phase !== 'idle') return
    asking.current = true
    try {
      const mic = await Camera.requestMicrophonePermissionsAsync()
      const cam = mic.granted ? await Camera.requestCameraPermissionsAsync() : null
      if (!mic.granted || !cam?.granted) {
        Alert.alert('Microphone and camera needed', 'Allow both in the phone settings to speak your remark.')
        return
      }
      begun.current = false
      setSeconds(0)
      setPhase('starting')
      props.onRecordingChange?.(true)
    } catch (e) {
      Alert.alert('Could not start recording', e instanceof Error ? e.message : 'Please try again.')
    } finally {
      asking.current = false
    }
  }

  function close() {
    setPhase('idle')
    props.onRecordingChange?.(false)
  }

  /** Runs once the camera is ready, until the driver stops, the limit is reached or the app is left. */
  async function record() {
    if (begun.current || !camera.current) return
    begun.current = true
    const startedAt = Date.now()
    setPhase('recording')
    const timer = setInterval(() => setSeconds((Date.now() - startedAt) / 1000), 500)
    let length = 0
    try {
      const video = await camera.current.recordAsync({ maxDuration: MAX_SECONDS })
      length = Math.min((Date.now() - startedAt) / 1000, MAX_SECONDS)
      if (length < 1) return // tapped by mistake
      if (!video?.uri) throw new Error('No recording was made.')
      setPhase('saving')
      await props.onRecorded(video.uri, Math.round(length * 10) / 10)
    } catch (e) {
      if (Date.now() - startedAt > 1500) {
        Alert.alert('Recording was not saved', e instanceof Error ? e.message : 'Please record it again.')
      }
    } finally {
      clearInterval(timer)
      close()
    }
  }

  // The camera never got ready (in use by another app).
  const closeRef = useRef(close)
  useEffect(() => {
    closeRef.current = close
  })
  useEffect(() => {
    if (phase !== 'starting') return
    const t = setTimeout(() => {
      closeRef.current()
      Alert.alert('Could not start recording', 'The camera did not open. Close other apps that use it and try again.')
    }, 10_000)
    return () => clearTimeout(t)
  }, [phase])

  if (phase === 'idle') {
    return (
      <TouchableOpacity
        onPress={() => void open()}
        disabled={props.disabled}
        accessibilityRole="button"
        accessibilityLabel="Speak your remark"
        className="py-4 rounded-xl items-center border bg-blue-50 border-blue-300"
      >
        <Text className="text-base font-bold text-blue-800">🎤 Tap and speak</Text>
      </TouchableOpacity>
    )
  }

  return (
    <View className="flex-row items-center gap-3">
      <View style={{ width: 72, height: 96, borderRadius: 12, overflow: 'hidden', backgroundColor: '#000' }}>
        <CameraView
          ref={camera}
          style={{ flex: 1 }}
          mode="video"
          facing="back"
          videoQuality="480p"
          videoBitrate={VIDEO_BITRATE}
          onCameraReady={() => void record()}
          onMountError={(e) => {
            close()
            Alert.alert('Could not start recording', e.message)
          }}
        />
      </View>
      <TouchableOpacity
        onPress={() => camera.current?.stopRecording()}
        disabled={phase !== 'recording'}
        accessibilityRole="button"
        accessibilityLabel="Stop recording"
        className={`flex-1 py-4 rounded-xl items-center ${phase === 'recording' ? 'bg-rose-600' : 'bg-slate-500'}`}
      >
        {phase === 'recording' ? (
          <Text className="text-base font-bold text-white">⏹ {clock(seconds)} — tap to finish</Text>
        ) : (
          <View className="flex-row items-center gap-2">
            <ActivityIndicator color="#fff" />
            <Text className="text-base font-bold text-white">{phase === 'starting' ? 'Wait…' : 'Saving…'}</Text>
          </View>
        )}
      </TouchableOpacity>
    </View>
  )
}
