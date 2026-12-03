import { useEffect, useState } from 'react'
import { BaseError, formatEther, type Address, type Hash } from 'viem'
import { injectedProvider, type InjectedProvider } from './chain'
import { confirmMaintenance, confirmSetup, importSchedulerDeployment, maintainScheduler, readScheduler, setupSteps, submitSetup, verifySchedulerFunding, verifyVaultLink, type MaintenanceAction, type Setup } from './setup'
import idleSamples from '../../evidence/idle-cron-samples.json'

export function loadSetup(account: Address): Setup {
  try {
    return JSON.parse(localStorage.getItem(setupKey(account)) ?? 'null') ?? { step: 0 }
  } catch {
    return { step: 0 }
  }
}

const setupKey = (account: Address) => 'catchup-setup:' + account.toLowerCase()

export function PersonalSetup({ account, state, onChange }: { account: Address; state: Setup; onChange: (next: Setup) => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [deploymentHash, setDeploymentHash] = useState('')

  function save(next: Setup) {
    localStorage.setItem(setupKey(account), JSON.stringify(next))
    onChange(next)
  }

  async function importDeployment() {
    if (busy || state.step !== 0 || state.pending || !/^0x[0-9a-fA-F]{64}$/.test(deploymentHash.trim())) return
    setBusy(true)
    setError('')
    try {
      save(await importSchedulerDeployment(deploymentHash.trim() as Hash, account))
    } catch (issue) {
      setError(issue instanceof BaseError ? issue.shortMessage : issue instanceof Error ? issue.message : 'Could not verify deployment.')
    } finally {
      setBusy(false)
    }
  }

  async function proceed() {
    const provider = injectedProvider()
    if (!provider || busy) return
    setBusy(true)
    setError('')
    try {
      const pending = state.pending ?? await submitSetup(provider, account, state)
      const submitted = { ...state, pending }
      save(submitted)
      const next = await confirmSetup(submitted)
      save(next)
      if (next.step === state.step) setError('The transaction reverted. Check your funds and retry the same step.')
    } catch (issue) {
      setError(issue instanceof BaseError ? issue.shortMessage : issue instanceof Error ? issue.message : 'Setup failed.')
    } finally {
      setBusy(false)
    }
  }

  async function checkExistingStep() {
    if (busy || state.pending || !state.scheduler) return
    setBusy(true)
    setError('')
    try {
      if (state.step === 1) await verifySchedulerFunding(state.scheduler)
      else if (state.step === 6 && state.vault) await verifyVaultLink(state.scheduler, state.vault, account)
      else return
      save({ ...state, step: state.step + 1 })
    } catch (issue) {
      setError(issue instanceof BaseError ? issue.shortMessage : issue instanceof Error ? issue.message : 'Could not read Lasna reserve.')
    } finally {
      setBusy(false)
    }
  }

  return <section className="card judge-panel">
    <h2>{state.step === setupSteps.length ? 'Personal testnet vault ready' : 'Set up a personal testnet vault'}</h2>
    {state.step < setupSteps.length && <>
      <p>Use your own wallet with at least 1.5 lREACT and 0.003 Base Sepolia ETH plus gas. Each step opens a wallet prompt. Progress is saved in this browser.</p>
      <p><strong>{state.step + 1} / {setupSteps.length} · {setupSteps[state.step]}</strong></p>
      <button className="button primary" disabled={busy} onClick={() => void proceed()}>{busy ? 'Waiting…' : state.pending ? 'Check submitted transaction' : 'Confirm step in wallet'}</button>
      {state.pending && <p className="break-address">Transaction {state.pending}</p>}
      {state.step === 1 && !state.pending && <div className="judge-actions">
        <button className="button" disabled={busy} onClick={() => void checkExistingStep()}>Verify existing Lasna reserve</button>
      </div>}
      {state.step === 6 && !state.pending && <>
        <p className="break-address">Base Sepolia vault {state.vault}</p>
        <div className="judge-actions">
          <button className="button" disabled={busy} onClick={() => void checkExistingStep()}>Verify vault link on Lasna</button>
        </div>
      </>}
      {state.step === 0 && !state.pending && <details>
        <summary>Continue from a scheduler deployed outside this browser</summary>
        <div className="judge-fields">
          <label>Lasna deployment hash<input value={deploymentHash} onChange={event => setDeploymentHash(event.target.value)} placeholder="0x…" /></label>
        </div>
        <button className="button" disabled={busy || !/^0x[0-9a-fA-F]{64}$/.test(deploymentHash.trim())} onClick={() => void importDeployment()}>Verify deployment</button>
      </details>}
    </>}
    {error && <p role="alert" className="error">{error}</p>}
  </section>
}

export function SchedulerStatus({ scheduler, vault, refreshKey, owner, reviewerProvider }: { scheduler: Address; vault: Address; refreshKey: number; owner?: Address; reviewerProvider?: InjectedProvider }) {
  const [status, setStatus] = useState<Awaited<ReturnType<typeof readScheduler>>>()
  const [error, setError] = useState(false)
  const [revision, setRevision] = useState(0)
  const [busy, setBusy] = useState(false)
  const [pending, setPending] = useState<{ action: MaintenanceAction; hash: Hash }>()
  const [confirmed, setConfirmed] = useState<{ action: MaintenanceAction; hash: Hash }>()
  const [actionError, setActionError] = useState('')
  useEffect(() => {
    let current = true
    readScheduler(scheduler, vault).then(result => {
      if (current) { setStatus(result); setError(false) }
    }).catch(() => {
      if (current) setError(true)
    })
    return () => { current = false }
  }, [scheduler, vault, refreshKey, revision])

  async function run(action: MaintenanceAction) {
    const provider = reviewerProvider ?? injectedProvider()
    if (!owner || !provider || busy) return
    setBusy(true)
    setActionError('')
    try {
      const hash = pending?.hash ?? await maintainScheduler(provider, owner, scheduler, vault, action)
      setPending({ action, hash })
      const receipt = await confirmMaintenance(hash, action)
      setPending(undefined)
      setRevision(value => value + 1)
      if (receipt.status !== 'success') setActionError('The network reverted the transaction.')
      else setConfirmed({ action, hash: receipt.transactionHash })
    } catch (issue) {
      setActionError(issue instanceof BaseError ? issue.shortMessage : issue instanceof Error ? issue.message : 'Transaction failed.')
    } finally {
      setBusy(false)
    }
  }
  const total = idleSamples.samples.reduce((sum, sample) => sum + BigInt(sample.reserveDeltaWei), 0n)
  const average = total / BigInt(idleSamples.samples.length)
  return <section className="card judge-panel">
    <h2>Automation fees</h2>
    {error ? <p role="status">Fee status unavailable. Refresh to retry.</p> : status ? <>
      <p role="status"><strong>{status.paused ? 'Scheduler paused' : status.needsFunding ? 'Funding or debt settlement required' : 'Fee balances available'}</strong></p>
      <p>Lasna reserve {status.reserve} lREACT · Lasna debt {status.debt} lREACT · Base callback reserve {status.callbackReserve} ETH · Base callback debt {status.callbackDebt} ETH</p>
      <p>Lasna block time {new Date(Number(status.timestamp) * 1000).toLocaleString()}</p>
      {!status.paused && status.idleCron !== undefined && <p>{status.idleCron ? 'Cron100 · both schedules inactive' : 'Cron10 · monitoring active schedules or synchronizing state'}</p>}
    </> : <p role="status">Reading fee balances…</p>}
    <p>{idleSamples.samples.length} historical Cron10 ticks without callbacks averaged {formatEther(average)} lREACT per tick. Runtime also depends on reactions and callback delivery.</p>
    {owner && status && <div className="judge-actions">
      {pending ? <button className="button" disabled={busy} onClick={() => void run(pending.action)}>Check submitted transaction</button> : <>
        <button className="button" disabled={busy} onClick={() => void run(status.paused ? 'resume' : 'pause')}>{status.paused ? 'Resume monitoring' : 'Pause monitoring'}</button>
        <button className="button" disabled={busy} onClick={() => void run('fundLasna')}>Add 1.5 lREACT</button>
        <button className="button" disabled={busy} onClick={() => void run('fundBase')}>Add 0.003 Base ETH</button>
      </>}
    </div>}
    {pending && <p className="break-address" role="status">Submitted {pending.hash}</p>}
    {confirmed && <p role="status">Confirmed on {confirmed.action === 'fundBase' ? 'Base Sepolia' : 'Lasna'}.{' '}
      <a href={(confirmed.action === 'fundBase' ? 'https://sepolia.basescan.org/tx/' : 'https://lasna.reactscan.net/tx/') + confirmed.hash}
        target="_blank" rel="noreferrer">View fee or scheduler transaction</a></p>}
    {actionError && <p className="error" role="alert">{actionError}</p>}
  </section>
}
