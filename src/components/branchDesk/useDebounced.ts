import { useEffect, useState } from 'react'

/** The trimmed text, 300 ms after typing stops. */
export function useDebounced(value: string) {
  const [v, setV] = useState(value)
  useEffect(() => {
    const t = window.setTimeout(() => setV(value.trim()), 300)
    return () => window.clearTimeout(t)
  }, [value])
  return v
}
