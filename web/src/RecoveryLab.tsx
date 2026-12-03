import { useState } from 'react'

export function RecoveryLab() {
  const [budget, setBudget] = useState(30)
  const [timing, setTiming] = useState('late')
  const [cancelled, setCancelled] = useState(true)
  const [result, setResult] = useState<{ family: number; service: number; reason: string }>()

  function recover() {
    // Two due dates have passed. Only the current period is evaluated.
    const onTime = timing === 'grace'
    const catchesUp = timing === 'late' && budget >= 30
    const family = onTime || catchesUp ? 30 : 0
    setResult({
      family,
      service: !cancelled && onTime ? 20 : 0,
      reason: onTime ? 'The latest period is still inside grace.' : catchesUp ? 'The latest period can use the catch-up budget.'
        : timing === 'late' ? 'The catch-up budget cannot cover a full payment.' : 'The catch-up deadline has passed.',
    })
  }

  return <section className="card judge-panel">
    <div><span className="pill neutral">Simulation</span><h2>Try a recovery</h2></div>
    <p>Simulation with 100 TEST and two due dates already passed. Family allowance is 30 TEST and the service bill is 20 TEST.</p>
    <div className="judge-fields" onChange={() => setResult(undefined)}>
      <label>Family catch-up budget<select value={budget} onChange={event => setBudget(Number(event.target.value))}>
        {[0, 20, 30, 60].map(value => <option key={value} value={value}>{value} TEST</option>)}
      </select></label>
      <label>Resume the scheduler<select value={timing} onChange={event => setTiming(event.target.value)}>
        <option value="grace">During on-time grace</option><option value="late">During family catch-up window</option><option value="expired">After catch-up deadline</option>
      </select></label>
      <label className="check-field"><input type="checkbox" checked={cancelled} onChange={event => setCancelled(event.target.checked)} />Cancel service during outage</label>
    </div>
    <div className="judge-actions">
      <button className="button primary" onClick={recover}>Recover payments</button>
    </div>
    {result && <div className="schedule-review" role="status">
      <strong>Family {result.family} TEST · Service {result.service} TEST · Vault {100 - result.family - result.service} TEST</strong>
      <p>{result.reason} The older period is skipped. {cancelled ? 'The service was cancelled.' : result.service ? 'The service was paid within grace.' : 'The service only pays within grace.'}</p>
    </div>}
  </section>
}

