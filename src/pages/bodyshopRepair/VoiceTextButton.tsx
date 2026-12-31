// "Speak": the advisor says in Hindi or English how the accident happened; the text comes back in English.
import { useEffect, useRef, useState } from 'react'
import { transcribeAccidentVoice } from '../../lib/api/claimIntimationForm'

const MAX_SECONDS = 120

export function VoiceTextButton({ parts, place, onText }: { parts: string[]; place: string; onText: (text: string) => void }) {
  const [state, setState] = useState<'idle' | 'recording' | 'working'>('idle')
  const [seconds, setSeconds] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const rec = useRef<MediaRecorder | null>(null)
  const gone = useRef(false)
  const latest = useRef({ parts, place, onText })
  useEffect(() => { latest.current = { parts, place, onText } })

  useEffect(() => {
    gone.current = false
    return () => { gone.current = true; if (rec.current?.state === 'recording') rec.current.stop() }
  }, [])
  useEffect(() => {
    if (state !== 'recording') return
    const from = Date.now()
    const t = window.setInterval(() => {
      const s = Math.floor((Date.now() - from) / 1000)
      setSeconds(s)
      if (s >= MAX_SECONDS && rec.current?.state === 'recording') rec.current.stop()
    }, 500)
    return () => window.clearInterval(t)
  }, [state])

  const start = async () => {
    setError(null)
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') { setError('This browser cannot record. Please type.'); return }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      const mimeType = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'].find((m) => MediaRecorder.isTypeSupported(m))
      const r = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream)
      const chunks: Blob[] = []
      r.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data) }
      r.onstop = () => {
        stream.getTracks().forEach((t) => t.stop())
        if (!gone.current) void finish(new Blob(chunks, { type: r.mimeType || mimeType || 'audio/webm' }))
      }
      rec.current = r
      r.start()
      setSeconds(0)
      setState('recording')
    } catch (e) {
      setError(e instanceof Error && e.name === 'NotAllowedError' ? 'Allow the microphone in the browser, or type.' : 'The microphone did not start. Please type.')
    }
  }
  const finish = async (blob: Blob) => {
    if (blob.size < 400) { setState('idle'); setError('Too short. Speak for a few seconds.'); return }
    setState('working')
    try {
      const base64 = await new Promise<string>((resolve, reject) => {
        const fr = new FileReader()
        fr.onloadend = () => resolve(String(fr.result ?? ''))
        fr.onerror = () => reject(new Error('Could not read the recording.'))
        fr.readAsDataURL(blob)
      })
      const res = await transcribeAccidentVoice({ audio_base64: base64, mime_type: blob.type, damaged_parts: latest.current.parts, accident_place: latest.current.place })
      if (!gone.current) latest.current.onText(res.polished_cause)
    } catch (e) {
      if (!gone.current) setError(e instanceof Error ? e.message : 'Could not write it down. Speak again or type.')
    } finally {
      if (!gone.current) setState('idle')
    }
  }

  return (
    <span className="rtc-row">
      {error && <span className="rtc-late" role="alert">{error}</span>}
      <button type="button" className={`rtc-btn rtc-btn--small${state === 'recording' ? ' rtc-btn--danger' : ''}`} disabled={state === 'working'}
        onClick={() => (state === 'recording' ? rec.current?.stop() : void start())}>
        {state === 'recording' ? `Stop (${seconds} s)` : state === 'working' ? 'Writing it in English…' : 'Speak (Hindi or English)'}
      </button>
    </span>
  )
}
