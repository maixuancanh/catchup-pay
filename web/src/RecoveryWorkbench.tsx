import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { ArrowDown, ArrowRight, ChevronDown, Clock3, Landmark, ReceiptText, Users } from 'lucide-react'
import outage from '../../evidence/shared-outage-v2-verification.json'
import lateOutage from '../../evidence/shared-outage-late-v2-verification.json'
import { baseExplorer } from './chain'
import './workbench.css'

const onTimeEnds = 60
const catchUpEnds = 120
const scaleEnd = 180
const allowance = 30
const startingBalance = 100
const recoveryOutcomes = [
  { label: 'Restored within 480 seconds', amount: '30 TEST', result: 'Refill at +79s · paid at +89s', hash: outage.callback },
  { label: 'Restored after the deadline', amount: '0 TEST', result: 'Refill at +481s · expiry recorded at +482s', hash: lateOutage.expiryCallback },
  { label: 'Next scheduled period', amount: '30 TEST', result: 'Due at +600s · paid at +603s', hash: lateOutage.callback },
]

export function RecoveryWorkbench({ onLive }: { onLive: () => void }) {
  const track = useRef<HTMLElement>(null)
  const manual = useRef(false)
  const [elapsed, setElapsed] = useState(0)
  const [limit, setLimit] = useState(30)
  const phase = elapsed < onTimeEnds ? 'on-time' : elapsed < catchUpEnds ? 'catch-up' : 'expired'
  const paid = phase === 'on-time' || (phase === 'catch-up' && limit >= allowance) ? allowance : 0
  const routeProgress = Math.min(elapsed, catchUpEnds) / catchUpEnds
  const decision = phase === 'expired' ? 'The period expired. The vault keeps the money.'
    : paid === 0 ? 'The limit is below 30 TEST. This installment stays unpaid.'
    : phase === 'on-time' ? 'The family payment is still on time. The catch-up limit stays intact.'
      : 'The family receives one late installment within the limit.'

  useEffect(() => {
    const element = track.current
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
    if (!element) return
    let frame = 0
    let lastScroll = window.scrollY
    function update() {
      frame = 0
      const current = window.scrollY
      if (current === lastScroll) return
      lastScroll = current
      if (manual.current || reduced.matches || !element) return
      const box = element.getBoundingClientRect()
      const panel = element.firstElementChild
      if (!panel) return
      const stickyTop = Number.parseFloat(getComputedStyle(panel).top)
      if (!Number.isFinite(stickyTop) || box.top > stickyTop || box.bottom <= stickyTop) return
      const span = box.height - panel.getBoundingClientRect().height
      if (span < 20) return
      const progress = Math.min(1, Math.max(0, (stickyTop - box.top) / span))
      setElapsed(Math.round(progress * scaleEnd))
    }
    const scroll = () => { if (!frame) frame = window.requestAnimationFrame(update) }
    const resumeScroll = () => { manual.current = false }
    window.addEventListener('scroll', scroll, { passive: true })
    window.addEventListener('wheel', resumeScroll, { passive: true })
    window.addEventListener('touchmove', resumeScroll, { passive: true })
    return () => {
      window.removeEventListener('scroll', scroll)
      window.removeEventListener('wheel', resumeScroll)
      window.removeEventListener('touchmove', resumeScroll)
      window.cancelAnimationFrame(frame)
    }
  }, [])

  useEffect(() => {
    if (window.location.hash === '#proof') {
      document.getElementById('proof')?.scrollIntoView({ behavior: 'instant' })
    }
  }, [])

  function selectTime(seconds: number) {
    manual.current = true
    setElapsed(seconds)
  }

  return <div className="workbench">
    <header className="workbench-intro">
      <div className="bench-intro-copy">
      <h1>What happens when a <em>payment is missed?</em></h1>
      <p>CatchUp Pay automates recurring payments from a funded vault. Set a limit for late payments so a missed family allowance can still go through while a cancelled bill stays unpaid.</p>
      <div className="workbench-links">
        <a className="bench-button primary" href="#recovery-bench">Try the simulation <ArrowDown size={17} /></a>
        <button className="bench-text-button" onClick={onLive}>Create a testnet schedule <ArrowRight size={17} /></button>
      </div>
      </div>
      <a className="bench-note" href="#recovery-bench" aria-label="Try the missed payment simulation">
        <span className="bench-note-title"><Clock3 size={20} /> A missed payment</span>
        <p>“If it comes back late, pay the family. I’ve already cancelled the service.”</p>
        <div className="bench-note-sketch" aria-hidden="true">
          <Landmark /><span /><Users /><span className="bench-note-switch"><ArrowDown size={24} /></span>
        </div>
        <span className="bench-note-hint">Scroll to move time forward</span>
      </a>
    </header>

    <section className="home-notes" aria-labelledby="home-how-title">
      <h2 id="home-how-title">How it works</h2>
      <ol className="home-flow">
        <li><h3>Set the rules on Base</h3><p>Choose a recipient, amount and schedule. Set a deadline and a budget for any payment you allow to arrive late.</p></li>
        <li><h3>Reactive checks what’s due</h3><p>The scheduler on Lasna watches for eligible periods and sends a callback to Base Sepolia.</p></li>
        <li><h3>The vault decides what settles</h3><p>The vault checks the current period, available funds and your rules. It skips expired or cancelled payments and prevents paying a period twice.</p></li>
      </ol>
    </section>

    <section className="bench-scroll" id="recovery-bench" ref={track} aria-labelledby="bench-title">
      <div className="bench-sheet">
        <div className="bench-sidebar">
        <div className="bench-heading">
          <div><span className="bench-label">Simulation</span><h2 id="bench-title">Move the recovery time</h2></div>
          <p>Scroll through the payment window or drag the marker. The vault checks the same 30 TEST allowance each time.</p>
        </div>

        <div className="bench-timeline">
          <label htmlFor="recovery-time">Recovery time <output>{elapsed}s after due</output></label>
          <input id="recovery-time" type="range" min={0} max={scaleEnd} value={elapsed}
            aria-valuetext={`${elapsed} seconds after due, ${phase}`}
            onChange={event => selectTime(Number(event.target.value))} />
          <div className="bench-zones" aria-hidden="true"><span>On time</span><span>Catch-up window</span><span>Expired</span></div>
        </div>
        <div className="bench-controls">
          <button className="bench-button" aria-pressed={phase === 'catch-up'} onClick={() => selectTime(90)}>Within window</button>
          <button className="bench-button" aria-pressed={phase === 'expired'} onClick={() => selectTime(150)}>After expiry</button>
          <label>Catch-up limit <span className="budget-picker">
            <select value={limit} onChange={event => setLimit(Number(event.target.value))}>
              {[0, 20, 30, 60].map(value => <option key={value} value={value}>{value} TEST</option>)}
            </select>
            <ChevronDown size={15} aria-hidden="true" />
          </span></label>
        </div>
        <p className="bench-decision" aria-live="polite">{decision}</p>
        </div>
        <div className="bench-flow" data-phase={phase} style={{ '--route': routeProgress } as CSSProperties}>
          <div className="bench-node vault-node"><div className="bench-drawing"><Landmark aria-hidden="true" /></div><span>Payment vault</span>
            <strong>{startingBalance - paid} <small>TEST</small></strong><small>Started with 100 TEST</small></div>
          <div className={`bench-wire family-wire ${paid ? 'conducting' : ''}`} aria-hidden="true">
            <i /><span>{paid ? '→' : '×'}</span>
          </div>
          <div className="bench-node family-node"><div className="bench-drawing"><Users aria-hidden="true" /></div><span>Family allowance</span>
            <strong>{paid} <small>TEST</small></strong><small>{paid ? (phase === 'on-time' ? 'Paid on time' : 'Paid late') : phase === 'expired' ? 'Expired' : 'Limit too low'}</small></div>
          <div className="bench-wire service-wire" aria-hidden="true"><span>×</span></div>
          <div className="bench-node service-node"><div className="bench-drawing"><ReceiptText aria-hidden="true" /></div><span>Service bill</span>
            <strong>0 <small>TEST</small></strong><small>Cancelled</small></div>
        </div>
      </div>
    </section>

    <section id="proof" className="bench-proof" aria-labelledby="bench-proof-title">
      <span className="bench-label">Recorded on Base Sepolia and Lasna</span>
      <h2 id="bench-proof-title">What gets paid after an outage?</h2>
      <p>Times are measured from the first due date. Both testnet vaults had the same 480-second catch-up deadline. An operator restored callback funding at different times. Both payers left their schedules running.</p>
      <ul className="outage-outcomes">
        {recoveryOutcomes.map(row => <li key={row.hash}>
          <span>{row.label}<small>{row.result}</small></span>
          <strong>{row.amount}</strong>
          <a href={baseExplorer('tx', row.hash)} target="_blank" rel="noreferrer" aria-label={`View receipt for ${row.result}`}>Receipt ↗</a>
        </li>)}
      </ul>
      <p>The last two receipts follow consecutive periods of the same vault. Neither payer signed during recovery.</p>
      <div className="workbench-links">
        <a className="bench-button" href={baseExplorer('tx', outage.repair)}>Early refill</a>
        <a className="bench-button" href={baseExplorer('tx', lateOutage.repair)}>Late refill</a>
        <a className="bench-button" href={'https://lasna.reactscan.net/tx/' + outage.recoveryReaction}>Lasna reaction</a>
        <a className="bench-button primary" href="/catchup-pay-demo.mp4">Watch the testnet demo</a>
      </div>
    </section>

    <section className="home-notes" aria-labelledby="home-live-title">
      <h2 id="home-live-title">Create a real testnet schedule</h2>
      <p>Use a wallet with Base Sepolia ETH for gas. In Live, claim 100 TEST, choose a preset and confirm your schedule. Open Activity to see payments and skipped periods as they’re recorded.</p>
      <p>The shared scheduler uses operator-funded reserves on Lasna and Base Sepolia. The simulation and recorded transactions are available without a wallet.</p>
      <div className="workbench-links"><button className="bench-button primary" onClick={onLive}>Try live on testnet <ArrowRight size={17} /></button></div>
    </section>
  </div>
}
