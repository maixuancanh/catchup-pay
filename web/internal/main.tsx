import { History } from 'lucide-react'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { Live } from '../src/OperatorVault'
import '../src/styles.css'

createRoot(document.getElementById('root')!).render(<StrictMode>
  <header className="topbar"><div className="container top-inner">
    <div className="brand"><span className="brand-symbol"><History size={23} /></span><strong>CatchUp Pay</strong></div>
  </div></header>
  <main className="container main">
    <div className="hero"><div>
      <h1>Testnet tools</h1>
      <p>Inspect the recorded vault or set up and maintain a personal testnet vault.</p>
    </div></div>
    <Live />
  </main>
</StrictMode>)
