import { useState, type FormEvent } from 'react'
import { BaseError, getAddress, parseUnits, zeroAddress, type Address, type Hash } from 'viem'
import { baseSepolia } from 'viem/chains'
import recorded from '../../evidence/loops.json'
import { TransactionMotion } from './LiveMotion'
import { baseClient, baseExplorer, injectedProvider, planNames, tokenAmount, vaultAbi, walletClient, type InjectedProvider, type VaultSnapshot } from './chain'

const maxAmount = (1n << 128n) - 1n
const maxDuration = 365n * 86400n

export function paymentWindow(period: bigint, grace: bigint, catchUpWindow: bigint, canCatchUp: boolean) {
  return canCatchUp && catchUpWindow > grace ? (catchUpWindow < period ? catchUpWindow : period) : grace
}

export function ScheduleEditor({ snapshot, account, onSaved, onBusy, reviewerProvider, sharedHub }: {
  snapshot: VaultSnapshot; account: Address; onSaved: () => void; onBusy: (busy: boolean) => void; reviewerProvider?: InjectedProvider; sharedHub?: Address
}) {
  const [preview, setPreview] = useState<Parameters<typeof save>[0]>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [hash, setHash] = useState<Hash>()
  const [confirmed, setConfirmed] = useState(false)
  const [preset, setPreset] = useState<0 | 1>(0)

  function prepare(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    setHash(undefined)
    setConfirmed(false)
    setPreview(undefined)
    const fields = new FormData(event.currentTarget)
    const read = (name: string) => String(fields.get(name) ?? '').trim()
    try {
      const id = read('plan') === '0' ? 0 : 1
      const recipient = getAddress(read('recipient'))
      if (recipient === zeroAddress || recipient.toLowerCase() === snapshot.address.toLowerCase()) throw new Error('Choose a recipient outside the vault.')
      const units = (name: string) => {
        const value = read(name)
        if (!/^\d+(\.\d+)?$/.test(value) || (value.split('.')[1]?.length ?? 0) > snapshot.decimals) throw new Error('Use a valid token amount and precision.')
        const result = parseUnits(value, snapshot.decimals)
        if (result > maxAmount) throw new Error('Token amount exceeds the contract limit.')
        return result
      }
      const amount = units('amount')
      const budget = units('budget')
      const duration = (name: string) => {
        const value = read(name)
        if (!/^\d+$/.test(value) || BigInt(value) > maxDuration) throw new Error('Use whole seconds, up to 365 days.')
        return BigInt(value)
      }
      const delay = duration('delay')
      const period = duration('period')
      const grace = duration('grace')
      const window = duration('window')
      if (amount === 0n || delay < 30n || grace === 0n || grace >= period) throw new Error('Use a positive amount, a start delay of at least 30 seconds, and a grace shorter than the period.')
      if (sharedHub && (period < 90n || grace < 45n || recipient.toLowerCase() === sharedHub.toLowerCase())) {
        throw new Error('Use a period of at least 90 seconds, a grace of at least 45 seconds, and a recipient outside the hub.')
      }
      if (window === 0n ? budget !== 0n : window <= grace || budget < amount) throw new Error('Disable catch-up with zero window and budget, or allow at least one payment beyond grace.')
      setPreview({ id, recipient, amount, delay, period, grace, window, budget, version: snapshot.plans[id].version })
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : 'Invalid schedule.')
    }
  }

  async function save(plan: { id: 0 | 1; recipient: Address; amount: bigint; delay: bigint; period: bigint; grace: bigint; window: bigint; budget: bigint; version: bigint }) {
    const provider = reviewerProvider ?? injectedProvider()
    if (!provider || busy) return
    setBusy(true)
    onBusy(true)
    setError('')
    try {
      const wallet = walletClient(provider)
      if (await wallet.getChainId() !== baseSepolia.id) await wallet.switchChain({ id: baseSepolia.id })
      let submitted = hash
      if (!submitted) {
        const contract = { address: snapshot.address, abi: vaultAbi } as const
        const [block, current] = await Promise.all([
          baseClient.getBlock(), baseClient.readContract({ ...contract, functionName: 'getPlan', args: [plan.id] }),
        ])
        if (current.version !== plan.version) throw new Error('The schedule changed. Refresh and review again.')
        const { request } = await baseClient.simulateContract({ ...contract, address: sharedHub ?? snapshot.address, account, functionName: 'setPlan',
          args: [plan.id, plan.recipient, plan.amount, block.timestamp + plan.delay, plan.period, plan.grace, plan.window, plan.budget] })
        submitted = await wallet.writeContract(request)
        setHash(submitted)
      }
      const receipt = await baseClient.waitForTransactionReceipt({ hash: submitted, timeout: 45_000 })
      if (receipt.status !== 'success') {
        setHash(undefined)
        throw new Error('Base Sepolia reverted the schedule change. Review the start delay and try again.')
      }
      setConfirmed(true)
      setPreview(undefined)
      onSaved()
    } catch (issue) {
      setError(issue instanceof BaseError ? issue.shortMessage : issue instanceof Error ? issue.message : 'Could not save schedule.')
    } finally {
      setBusy(false)
      onBusy(false)
    }
  }

  return <section className="card judge-panel">
    <h2>Create or replace a schedule</h2>
    <p>Saving replaces the selected schedule and sets a new first due date.</p>
    {(reviewerProvider || sharedHub) && <div className="judge-actions" role="group" aria-label="Schedule presets">
      {planNames.map((name, id) => <button key={name} type="button" className="button"
        aria-pressed={preset === id} disabled={busy || (!!hash && !confirmed)} onClick={() => {
          setPreset(id === 0 ? 0 : 1)
          setPreview(undefined)
          setHash(undefined)
          setConfirmed(false)
        }}>{name} preset</button>)}
    </div>}
    <form key={preset} onSubmit={prepare} onChange={() => { if (!hash) setPreview(undefined) }}>
      <fieldset disabled={busy || (!!hash && !confirmed)} className="judge-fields">
        {sharedHub ? <input type="hidden" name="plan" value={preset} />
          : <label>Schedule<select name="plan" defaultValue={preset}>{planNames.map((name, id) => <option value={id} key={name}>{name}</option>)}</select></label>}
        <label>Recipient address<input name="recipient" placeholder="0x…" defaultValue={reviewerProvider || sharedHub ? (preset === 0 ? recorded.family : recorded.service) : undefined} required /></label>
        <label>Payment ({snapshot.symbol})<input name="amount" defaultValue={preset === 0 ? '30' : '20'} required inputMode="decimal" /></label>
        <label>Start delay (seconds)<input name="delay" defaultValue="120" required inputMode="numeric" /></label>
        <label>Period (seconds)<input name="period" defaultValue="180" required inputMode="numeric" /></label>
        <label>On-time grace (seconds)<input name="grace" defaultValue="45" required inputMode="numeric" /></label>
        <label>Catch-up window (seconds)<input name="window" defaultValue={preset === 0 ? '120' : '0'} required inputMode="numeric" /></label>
        <label>Catch-up budget ({snapshot.symbol})<input name="budget" defaultValue={preset === 0 ? '30' : '0'} required inputMode="decimal" /></label>
      </fieldset>
      <button className="button" disabled={busy || (!!hash && !confirmed)}>Review schedule</button>
    </form>
    {preview && <div className="schedule-review">
      <p><strong>{planNames[preview.id]}</strong> pays {tokenAmount(preview.amount, snapshot.decimals)} {snapshot.symbol} to <code>{preview.recipient}</code>. The first due date is {String(preview.delay)} seconds after the block used to prepare the transaction.</p>
      <p>Each payment closes {String(paymentWindow(preview.period, preview.grace, preview.window, preview.budget >= preview.amount))} seconds after it is due. Only the current period can be paid. Late payments use the separate catch-up budget.</p>
      <button className="button primary" disabled={busy} onClick={() => void save(preview)}>{busy ? 'Waiting…' : hash ? 'Check submitted transaction' : reviewerProvider ? 'Save on Base Sepolia' : 'Confirm in wallet'}</button>
    </div>}
    {sharedHub && (busy || hash) && <TransactionMotion action="Save schedule" busy={busy} hash={hash} confirmed={confirmed} error={!!error} />}
    {!sharedHub && hash && <p role="status"><a href={baseExplorer('tx', hash)} target="_blank" rel="noreferrer">{confirmed ? 'Schedule saved on Base Sepolia' : 'View submitted transaction'}</a></p>}
    {error && <p className="error" role="alert">{error}</p>}
  </section>
}
