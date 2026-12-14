import { useState } from 'react'

/**
 * A form field's draft that follows its saved value: when the saved value changes (after this form or anyone
 * else saves it), the draft resets to it. Typing in other fields, and other forms on the page, are untouched.
 */
export function useDraft<T>(saved: T): [T, (v: T | ((prev: T) => T)) => void] {
  const key = JSON.stringify(saved)
  const [draft, setDraft] = useState<T>(saved)
  const [seen, setSeen] = useState(key)
  if (seen !== key) {
    setSeen(key)
    setDraft(saved)
  }
  return [draft, setDraft]
}
