import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'

/**
 * Renders a modal into <body>. Pages sit inside `.main` (its own stacking context, z-index 1),
 * which keeps an in-page modal below the top bars (z-index 60–72) and hides its header.
 */
export default function Portal({ children }: { children: ReactNode }) {
  return createPortal(children, document.body)
}
