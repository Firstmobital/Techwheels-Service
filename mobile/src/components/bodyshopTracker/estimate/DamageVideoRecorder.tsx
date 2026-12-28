/** Full-screen recorder for the damage video: the person shows each damaged part and says its name (the sound is kept). */
import { useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Alert, Modal, Text, TouchableOpacity, View } from 'react-native'
import { Camera, CameraView } from 'expo-camera'
import { VIDEO_MAX_SECONDS, VIDEO_MIN_SECONDS } from '../../../lib/bodyshopSteps/aiEstimate'

/** About 17 MB for 90 seconds: clear enough to see a scratch, and small enough to write down the sound (20 MB limit). */
const VIDEO_BITRATE = 1_400_000
const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`

export async function askForCameraAndMic(): Promise<boolean> {
  const cam = await Camera.requestCameraPermissionsAsync()
  const mic = cam.granted ? await Camera.requestMicrophonePermissionsAsync() : null
  if (cam.granted && mic?.granted) return true
  Alert.alert('Camera and microphone needed', 'Allow both in the phone settings. The AI needs to hear which parts are damaged.')
  return false
}

export function DamageVideoRecorder({ reg, onClose, onRecorded }: {
  reg: string
  onClose: () => void
  onRecorded: (uri: string, seconds: number) => void
}) {
  const camera = useRef<CameraView>(null)
  const cancelled = useRef(false)
  const startedAt = useRef(0)
  const [ready, setReady] = useState(false)
  const [phase, setPhase] = useState<'idle' | 'recording' | 'stopping'>('idle')
  const [seconds, setSeconds] = useState(0)

  useEffect(() => {
    if (phase !== 'recording') return
    const t = setInterval(() => setSeconds((Date.now() - startedAt.current) / 1000), 500)
    return () => clearInterval(t)
  }, [phase])

  async function record() {
    if (!camera.current || phase !== 'idle') return
    startedAt.current = Date.now()
    setSeconds(0)
    setPhase('recording')
    try {
      const video = await camera.current.recordAsync({ maxDuration: VIDEO_MAX_SECONDS })
      const length = Math.min((Date.now() - startedAt.current) / 1000, VIDEO_MAX_SECONDS)
      if (cancelled.current) return
      if (!video?.uri) throw new Error('No video was made.')
      if (length < VIDEO_MIN_SECONDS) {
        Alert.alert('Too short', 'Show every damaged part and say its name.')
        setPhase('idle')
        return
      }
      onRecorded(video.uri, Math.round(length * 10) / 10)
    } catch (e) {
      if (cancelled.current) return
      setPhase('idle')
      Alert.alert('The video was not saved', e instanceof Error ? e.message : 'Please record it again.')
    }
  }

  function close() {
    cancelled.current = true
    if (phase === 'recording') camera.current?.stopRecording()
    onClose()
  }

  const recording = phase === 'recording'
  return (
    <Modal visible animationType="slide" onRequestClose={close}>
      <View style={{ flex: 1, backgroundColor: '#000' }}>
        <CameraView
          ref={camera}
          style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }}
          mode="video"
          facing="back"
          videoQuality="720p"
          videoBitrate={VIDEO_BITRATE}
          onCameraReady={() => setReady(true)}
          onMountError={(e) => { Alert.alert('The camera did not open', e.message); close() }}
        />
        <View style={{ paddingTop: 52, paddingHorizontal: 16, paddingBottom: 12, backgroundColor: 'rgba(0,0,0,0.55)', flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <TouchableOpacity onPress={close} accessibilityRole="button" accessibilityLabel="Close without saving" style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
            <Text style={{ color: '#fff', fontSize: 22 }}>✕</Text>
          </TouchableOpacity>
          <View style={{ flex: 1 }}>
            <Text style={{ color: '#fff', fontSize: 16, fontWeight: '700' }}>Damage video · {reg}</Text>
            <Text style={{ color: '#fff', fontSize: 13 }}>🎤 Sound on</Text>
          </View>
          <Text style={{ color: '#fff', fontSize: 17, fontWeight: '700' }}>{recording ? '● ' : ''}{clock(seconds)} / {clock(VIDEO_MAX_SECONDS)}</Text>
        </View>
        <View style={{ flex: 1 }} />
        <View style={{ padding: 16, paddingBottom: 36, gap: 14, backgroundColor: 'rgba(0,0,0,0.6)' }}>
          <View style={{ gap: 4 }}>
            <Text style={{ color: '#fff', fontSize: 16, fontWeight: '700' }}>Show and say</Text>
            <Text style={{ color: '#fff', fontSize: 15 }}>1. Go slowly around the car.</Text>
            <Text style={{ color: '#fff', fontSize: 15 }}>2. At each damage, say the part and what is wrong: “Front bumper, broken. Left lamp, scratched.”</Text>
            <Text style={{ color: '#fff', fontSize: 15 }}>3. Say what may be hurt behind it.</Text>
          </View>
          <TouchableOpacity
            onPress={() => { if (recording) { setPhase('stopping'); camera.current?.stopRecording() } else void record() }}
            disabled={!ready || phase === 'stopping'}
            accessibilityRole="button"
            style={{ minHeight: 56, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: recording ? '#B42318' : ready && phase === 'idle' ? '#1D4ED8' : '#4B5563' }}
          >
            {!ready || phase === 'stopping'
              ? <ActivityIndicator color="#fff" />
              : <Text style={{ color: '#fff', fontSize: 17, fontWeight: '700' }}>{recording ? 'Finish' : 'Start recording'}</Text>}
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
  )
}
