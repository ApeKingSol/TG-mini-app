import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { instrumentGameStore } from './utils/instrumentGameStore'

// Analytics hooks onto the store's actions before anything can call them.
instrumentGameStore()

// TonConnectUIProvider is mounted inside ProfileScreen (the only screen that uses it), so the
// TonConnect SDK ships in that screen's lazy chunk instead of the initial bundle.
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
