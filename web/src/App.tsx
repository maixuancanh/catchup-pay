import { Activity, ArrowRight, History } from 'lucide-react'
import { useState } from 'react'
import { Evidence } from './RecordedEvidence'
import { receiptStages } from './evidence'
import { replay } from './scenario'
import { ExplorerLink } from './Display'
import { SharedVault } from './SharedVault'
import { RecoveryWorkbench } from './RecoveryWorkbench'
import brandLogo from './catchup-pay-logo.png'
import './review-pages.css'

function Replay() {
  const [step, setStep] = useState(2)
  const frame = replay[step]
  return <>
    <RecordedRun />
    <Evidence />
    <section className="paper-panel replay-notebook" aria-labelledby="replay-timeline-title">
      <span className="bench-label">Simulation</span>
      <h2 id="replay-timeline-title">Follow the recovery</h2>
      <div className="paper-switch" role="group" aria-label="Replay step">
        {replay.map((item, index) => <button type="button" key={item.label}
          aria-pressed={index === step} onClick={() => setStep(index)}>{item.label}</button>)}
      </div>
      <div className="replay-entry" aria-live="polite">
        <h3>{frame.title}</h3>
        <p>{frame.description}</p>
        <dl className="recorded-totals">
          <div><dt>Family received</dt><dd>{frame.family} TEST</dd></div>
          <div><dt>Service received</dt><dd>{frame.service} TEST</dd></div>
          <div><dt>Vault balance</dt><dd>{frame.balance} TEST</dd></div>
        </dl>
      </div>
    </section>
  </>
}

function RecordedRun() {
  const callback = receiptStages.find(stage => stage.key === 'callback')
  if (!callback?.url) return null
  return <section className="paper-panel recorded-run" aria-labelledby="recorded-run-heading">
    <div>
      <span className="bench-label">Recorded on testnet</span>
      <h2 id="recorded-run-heading">See what actually settled</h2>
      <p>After the scheduler resumed, the Base Sepolia vault paid one eligible family installment. The cancelled service received zero.</p>
    </div>
    <dl className="recorded-totals">
      <div><dt>Family received</dt><dd>30 TEST</dd></div>
      <div><dt>Service received</dt><dd>0 TEST</dd></div>
      <div><dt>Vault retained</dt><dd>70 TEST</dd></div>
    </dl>
    <p>Balances at Base Sepolia block 64,872,467.</p>
    <ul className="proof-path" aria-label="Recorded transaction path">
      {receiptStages.filter(stage => stage.key === 'origin' || stage.key === 'reaction' || stage.key === 'callback').map(stage =>
        stage.url && <li key={stage.key}><ExplorerLink url={stage.url}>{stage.label}</ExplorerLink></li>)}
    </ul>
  </section>
}

export function App() {
  const [mode, setMode] = useState<'bench' | 'review' | 'replay'>('bench')
  function openMode(next: typeof mode) {
    setMode(next)
    window.scrollTo(0, 0)
  }
  return <div className={'workbench-page' + (mode === 'bench' ? '' : ' review-page')}>
    <header className="topbar"><div className="container top-inner">
      <a className="brand" href="/" aria-current={mode === 'bench' ? 'page' : undefined} onClick={event => {
        if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
        if (window.location.pathname !== '/' || window.location.hash || window.location.search) return
        event.preventDefault()
        openMode('bench')
      }}><img className="brand-logo" src={brandLogo} width={2172} height={724} alt="CatchUp Pay" /></a>
      <div className="mode-switch" role="group" aria-label="Data source">
        <button type="button" aria-pressed={mode === 'review'} onClick={() => openMode('review')}><Activity size={16} />Live</button>
        <button type="button" aria-pressed={mode === 'replay'} onClick={() => openMode('replay')}><History size={16} />Replay</button>
      </div>
    </div></header>
    <main className="container main">
      {mode === 'bench' ? <RecoveryWorkbench onLive={() => openMode('review')} /> : <>
      <div className="hero">
        <div><h1>{mode === 'review' ? 'Live payment recovery' : 'Payment replay'}</h1>
          <p>{mode === 'review' ? 'Connect a Base Sepolia wallet, create a schedule, and track payments made by Reactive Network.'
            : 'Review the testnet run, then step through a simulated recovery.'}</p></div>
      </div>
      {mode === 'replay' ? <Replay /> : <SharedVault />}
      </>}
    </main>
    <footer className="container footer"><span>CatchUp Pay</span><span>Base Sepolia <ArrowRight size={13} /> Lasna <ArrowRight size={13} /> Base Sepolia</span></footer>
  </div>
}
