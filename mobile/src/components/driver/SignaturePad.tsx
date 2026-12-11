/**
 * SignaturePad — finger signature captured as an SVG drawing (DRIVER-001).
 * Saved as an .svg file (no extra native dependency); web shows it in an <img>.
 */
import { useMemo, useRef, useState } from 'react'
import { PanResponder, Text, TouchableOpacity, View, type LayoutChangeEvent } from 'react-native'
import Svg, { Path } from 'react-native-svg'
import * as FileSystem from 'expo-file-system/legacy'

type Point = { x: number; y: number }

function strokeToPath(points: Point[]): string {
  if (points.length === 0) return ''
  const [first, ...rest] = points
  if (rest.length === 0) return `M${first!.x.toFixed(1)} ${first!.y.toFixed(1)} l0.1 0.1`
  return `M${first!.x.toFixed(1)} ${first!.y.toFixed(1)} ` + rest.map((p) => `L${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ')
}

function escapeXml(s: string): string {
  return s.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]!)
}

/** Build a standalone SVG document for the strokes. */
export function signatureToSvg(strokes: Point[][], width: number, height: number, caption?: string): string {
  const paths = strokes
    .filter((s) => s.length > 0)
    .map((s) => `<path d="${strokeToPath(s)}" fill="none" stroke="#0f172a" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>`)
    .join('')
  const w = Math.max(1, Math.round(width))
  const h = Math.max(1, Math.round(height))
  const text = caption
    ? `<text x="8" y="${h - 8}" font-family="sans-serif" font-size="11" fill="#64748b">${escapeXml(caption)}</text>`
    : ''
  return `<?xml version="1.0" encoding="UTF-8"?><svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="100%" height="100%" fill="#ffffff"/>${paths}${text}</svg>`
}

export type SignaturePadProps = {
  /** Called with a local file URI of the saved SVG. */
  onSave: (fileUri: string) => void | Promise<void>
  /** Printed in small text at the bottom of the saved image. */
  caption?: string
  disabled?: boolean
  height?: number
}

export function SignaturePad({ onSave, caption, disabled = false, height = 180 }: SignaturePadProps) {
  const [strokes, setStrokes] = useState<Point[][]>([])
  const [size, setSize] = useState({ width: 300, height })
  const [saving, setSaving] = useState(false)
  const current = useRef<Point[] | null>(null)

  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => !disabled,
        onMoveShouldSetPanResponder: () => !disabled,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: (e) => {
          const p = { x: e.nativeEvent.locationX, y: e.nativeEvent.locationY }
          current.current = [p]
          setStrokes((prev) => [...prev, [p]])
        },
        onPanResponderMove: (e) => {
          if (!current.current) return
          current.current.push({ x: e.nativeEvent.locationX, y: e.nativeEvent.locationY })
          const snapshot = [...current.current]
          setStrokes((prev) => [...prev.slice(0, -1), snapshot])
        },
        onPanResponderRelease: () => {
          current.current = null
        },
      }),
    [disabled],
  )

  const pointCount = strokes.reduce((n, s) => n + s.length, 0)
  const hasSignature = pointCount >= 10

  const onLayout = (e: LayoutChangeEvent) => {
    const { width, height: h } = e.nativeEvent.layout
    setSize({ width, height: h })
  }

  async function save() {
    if (!hasSignature || saving) return
    setSaving(true)
    try {
      const svg = signatureToSvg(strokes, size.width, size.height, caption)
      const dir = (FileSystem as unknown as { cacheDirectory?: string | null }).cacheDirectory ?? ''
      const uri = `${dir}signature_${Date.now()}.svg`
      await FileSystem.writeAsStringAsync(uri, svg, { encoding: 'utf8' })
      await onSave(uri)
      setStrokes([])
    } finally {
      setSaving(false)
    }
  }

  return (
    <View>
      <View
        onLayout={onLayout}
        {...responder.panHandlers}
        style={{ height }}
        className={`rounded-xl border-2 border-dashed ${disabled ? 'border-slate-200 bg-slate-50' : 'border-slate-300 bg-white'}`}
      >
        <Svg width="100%" height="100%">
          {strokes.map((s, i) => (
            <Path key={i} d={strokeToPath(s)} fill="none" stroke="#0f172a" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" />
          ))}
        </Svg>
        {strokes.length === 0 ? (
          <View pointerEvents="none" className="absolute inset-0 items-center justify-center">
            <Text className="text-slate-400 text-sm">Customer signs here</Text>
          </View>
        ) : null}
      </View>
      <View className="flex-row gap-2 mt-2">
        <TouchableOpacity
          onPress={() => setStrokes([])}
          disabled={strokes.length === 0 || saving}
          className="flex-1 py-2.5 rounded-xl border border-slate-200 bg-white items-center"
        >
          <Text className="text-slate-700 text-xs font-bold">Clear</Text>
        </TouchableOpacity>
        <TouchableOpacity
          onPress={() => void save()}
          disabled={!hasSignature || saving || disabled}
          className={`flex-1 py-2.5 rounded-xl items-center ${hasSignature && !saving && !disabled ? 'bg-blue-600' : 'bg-slate-300'}`}
        >
          <Text className="text-white text-xs font-bold">{saving ? 'Saving…' : 'Save signature'}</Text>
        </TouchableOpacity>
      </View>
    </View>
  )
}
