import { useEffect, useRef, type ReactNode } from 'react'

/** Small modal used by the car screen (move back, hold, promised date, told share, cancel). */
export function CarDialog({
  title,
  children,
  onClose,
  onSubmit,
  submitLabel,
  submitDisabled,
  busy,
  danger,
}: {
  title: string
  children: ReactNode
  onClose: () => void
  onSubmit: () => void
  submitLabel: string
  submitDisabled?: boolean
  busy?: boolean
  danger?: boolean
}) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const first = ref.current?.querySelector<HTMLElement>('input, select, textarea, button')
    first?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div className="rtc-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="rtc-dialog" role="dialog" aria-modal="true" aria-labelledby="rtc-dialog-title" ref={ref}>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (!submitDisabled && !busy) onSubmit()
          }}
        >
          <h2 id="rtc-dialog-title">{title}</h2>
          <div className="rtc-dialog__body">{children}</div>
          <div className="rtc-dialog__actions">
            <button type="button" className="rtc-btn" onClick={onClose}>Close</button>
            <button type="submit" className={danger ? 'rtc-btn rtc-btn--danger' : 'rtc-btn rtc-btn--primary'} disabled={submitDisabled || busy}>
              {busy ? 'Saving…' : submitLabel}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
