import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import './index.css'
import './App.css'
import App from './App.tsx'

// After a new deploy, tabs still running the old build request page chunks
// that no longer exist, so lazy pages fail to load and render blank.
// Reload once onto the new build; the time guard prevents reload loops.
window.addEventListener('vite:preloadError', (event) => {
  event.preventDefault()
  const key = 'chunk-reload-at'
  let last = 0
  try { last = Number(sessionStorage.getItem(key) || 0) } catch { /* storage unavailable */ }
  if (Date.now() - last > 10_000) {
    try { sessionStorage.setItem(key, String(Date.now())) } catch { /* storage unavailable */ }
    window.location.reload()
  }
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>,
)
