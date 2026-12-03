import { useEffect, useRef, useState } from 'react'
import { BaseError, encodeFunctionData, erc20Abi, getAddress, isAddress, parseAbi, parseUnits, zeroAddress, type Address, type Hash } from 'viem'
import { baseSepolia } from 'viem/chains'
import { baseClient, baseExplorer, injectedProvider, lasnaClient, planNames, readRecentPayments, readRecentSkips, readVault, shortAddress, tokenAmount, walletClient } from './chain'
import { paymentWindow, ScheduleEditor } from './ScheduleEditor'
import { SettlementMotion, TransactionMotion } from './LiveMotion'

const config = import.meta.env.VITE_CATCHUP_SHARED_HUB ?? ''
const hub = isAddress(config) && config.toLowerCase() !== zeroAddress ? getAddress(config) : undefined
const abi = parseAbi([
  'function vaultOf(address) view returns (address)', 'function paused(address) view returns (bool)',
  'function claimed(address) view returns (bool)', 'function token() view returns (address)',
  'function claimTestCredit()', 'function setPaused(bool)', 'function cancelPlan(uint8)',
  'function deposit(uint256)', 'function withdraw(uint256)',
  'function activePayerCount() view returns (uint256)', 'function MAX_ACTIVE_PAYERS() view returns (uint256)',
  'function _CALLBACK_SENDER() view returns (address)', 'function _CALLBACK_PROXY() view returns (address)',
])
const feeAbi = parseAbi(['function reserves(address) view returns (uint256)', 'function debt(address) view returns (uint256)'])
const omni = '0x8888888888888888888888888888888888888888'
const baseProxy = '0x476F44b11F5C942c58f4c8E3d0300E5710743585'
const historyBlocks = 10_000n
const lasnaIdleHour = parseUnits('0.0789655', 18)
const baseLowReserve = parseUnits('0.0005', 18)

function fundingStatus({ lasnaReserve, lasnaDebt, baseReserve, baseDebt }: Awaited<ReturnType<typeof readOperations>>) {
  if (lasnaDebt > 0n || baseDebt > 0n) return 'Automation has unpaid fees. Testnet payments may be delayed.'
  if (lasnaReserve === 0n || baseReserve === 0n) return 'Automation is out of funds on at least one network.'
  if (lasnaReserve < lasnaIdleHour || baseReserve < baseLowReserve) {
    return 'Automation reserves are low. A new payment may be delayed.'
  }
  return 'Automation reserves available.'
}

async function readOperations(address: Address) {
  const scheduler = await baseClient.readContract({ address, abi, functionName: '_CALLBACK_SENDER' })
  const [lasnaReserve, lasnaDebt, baseReserve, baseDebt] = await Promise.all([
    lasnaClient.readContract({ address: omni, abi: feeAbi, functionName: 'reserves', args: [scheduler] }),
    lasnaClient.readContract({ address: omni, abi: feeAbi, functionName: 'debt', args: [scheduler] }),
    baseClient.readContract({ address: baseProxy, abi: feeAbi, functionName: 'reserves', args: [address] }),
    baseClient.readContract({ address: baseProxy, abi: feeAbi, functionName: 'debt', args: [address] }),
  ])
  return { lasnaReserve, lasnaDebt, baseReserve, baseDebt }
}
const states = ['Inactive', 'Not due', 'On-time eligible', 'Catch-up eligible', 'Expired', 'Catch-up budget exceeded',
  'Paid', 'Skipped', 'Insufficient balance', 'Family payment takes priority']

async function read(address: Address, account: Address) {
  const contract = { address, abi } as const
  const [vault, paused, claimed, token, capacity] = await Promise.all([
    baseClient.readContract({ ...contract, functionName: 'vaultOf', args: [account] }),
    baseClient.readContract({ ...contract, functionName: 'paused', args: [account] }),
    baseClient.readContract({ ...contract, functionName: 'claimed', args: [account] }),
    baseClient.readContract({ ...contract, functionName: 'token' }),
    Promise.all([
      baseClient.readContract({ ...contract, functionName: 'activePayerCount' }),
      baseClient.readContract({ ...contract, functionName: 'MAX_ACTIVE_PAYERS' }),
    ]).catch(() => undefined),
  ])
  const snapshot = vault === zeroAddress ? undefined : await readVault(vault)
  return { paused, claimed, token, snapshot, capacity }
}

const describe = (issue: unknown) => issue instanceof BaseError ? issue.shortMessage : issue instanceof Error ? issue.message : 'Request failed.'
const date = (time: bigint) => new Date(Number(time) * 1000).toLocaleString()

export function SharedVault() {
  const [account, setAccount] = useState<Address>()
  const [state, setState] = useState<Awaited<ReturnType<typeof read>>>()
  const [payments, setPayments] = useState<Awaited<ReturnType<typeof readRecentPayments>>>([])
  const [skips, setSkips] = useState<Awaited<ReturnType<typeof readRecentSkips>>>([])
  const [historyBlock, setHistoryBlock] = useState<bigint>()
  const [operations, setOperations] = useState<Awaited<ReturnType<typeof readOperations>>>()
  const [confirmed, setConfirmed] = useState(false)
  const [actionLabel, setActionLabel] = useState('')
  const [version, setVersion] = useState(0)
  const [busy, setBusy] = useState(false)
  const [editing, setEditing] = useState(false)
  const [view, setView] = useState<'schedules' | 'activity' | 'funds'>('schedules')
  const [connecting, setConnecting] = useState(false)
  const [connectionError, setConnectionError] = useState('')
  const connectionAttempt = useRef<{ timer: number } | null>(null)
  const [error, setError] = useState('')
  const [readError, setReadError] = useState('')
  const [historyError, setHistoryError] = useState(false)
  const [hash, setHash] = useState<Hash>()
  const [amount, setAmount] = useState('')

  useEffect(() => {
    const provider = injectedProvider()
    const changed = (accounts: string[]) => {
      if (accounts.length && connectionAttempt.current) {
        window.clearTimeout(connectionAttempt.current.timer)
        connectionAttempt.current = null
        setConnecting(false)
      }
      setState(undefined)
      setPayments([])
      setSkips([])
      setHistoryBlock(undefined)
      setView('schedules')
      setHash(undefined)
      setActionLabel('')
      setError('')
      if (accounts.length) setConnectionError('')
      setAccount(accounts[0] ? getAddress(accounts[0]) : undefined)
    }
    provider?.on?.('accountsChanged', changed)
    return () => {
      provider?.removeListener?.('accountsChanged', changed)
      if (connectionAttempt.current) window.clearTimeout(connectionAttempt.current.timer)
      connectionAttempt.current = null
    }
  }, [])

  useEffect(() => {
    if (!hub) return
    const address = hub
    let active = true
    async function refresh() {
      const result = await readOperations(address).catch(() => undefined)
      if (active) setOperations(result)
    }
    void refresh()
    const timer = window.setInterval(refresh, 30_000)
    return () => { active = false; window.clearInterval(timer) }
  }, [])

  useEffect(() => {
    if (!hub || !account) return
    const address = hub
    const payer = account
    let active = true
    let reading = false
    async function refresh() {
      if (reading) return
      reading = true
      try {
        const result = await read(address, payer)
        if (!active) return
        setState(result)
        setReadError('')
        if (result.snapshot) {
          try {
            const { address, blockNumber } = result.snapshot
            const [next, skipped] = await Promise.all([
              readRecentPayments(address, blockNumber, historyBlocks),
              readRecentSkips(address, blockNumber, historyBlocks),
            ])
            if (active) {
              setPayments(next)
              setSkips(skipped)
              setHistoryBlock(blockNumber)
              setHistoryError(false)
            }
          } catch {
            if (active) setHistoryError(true)
          }
        }
      } catch (issue) {
        if (active) setReadError(describe(issue))
      } finally {
        reading = false
      }
    }
    void refresh()
    const timer = window.setInterval(refresh, 10_000)
    return () => { active = false; window.clearInterval(timer) }
  }, [account, version])

  async function connect() {
    if (connectionAttempt.current) return
    const provider = injectedProvider()
    setConnectionError('')
    if (!provider) {
      setConnectionError('No Ethereum wallet detected. Open this page in a browser with an Ethereum wallet, then try again.')
      return
    }
    setConnecting(true)
    // A wallet can leave its request unresolved if the extension prompt never opens.
    const attempt = { timer: window.setTimeout(() => {
      if (connectionAttempt.current !== attempt) return
      connectionAttempt.current = null
      setConnecting(false)
      setConnectionError('The wallet has not responded. Open or unlock the extension and approve or close any pending request, then try again.')
    }, 12_000) }
    connectionAttempt.current = attempt
    try {
      const [next] = await provider.request({ method: 'eth_requestAccounts' })
      if (connectionAttempt.current !== attempt) return
      if (!next) {
        setConnectionError('The wallet returned no account. Unlock it and select an account, then try again.')
        return
      }
      setState(undefined)
      setPayments([])
      setSkips([])
      setHistoryBlock(undefined)
      setHash(undefined)
      setAccount(getAddress(next))
    } catch (issue) {
      if (connectionAttempt.current !== attempt) return
      const code = issue instanceof Object && 'code' in issue ? issue.code : undefined
      setConnectionError(code === 4001
        ? 'Connection declined. Try again when you are ready to approve it in your wallet.'
        : code === -32002
          ? 'A connection request is already open. Open the wallet extension and approve or close that request, then try again.'
          : 'The wallet could not connect. Open or unlock the extension and try again. ' + describe(issue))
    } finally {
      if (connectionAttempt.current === attempt) {
        window.clearTimeout(attempt.timer)
        connectionAttempt.current = null
        setConnecting(false)
      }
    }
  }

  async function send(action: 'claim' | 'pause' | 'cancel' | 'approve' | 'deposit' | 'withdraw', id = 0) {
    const provider = injectedProvider()
    if (!provider || !hub || !account || !state || busy) return
    setBusy(true)
    setError('')
    setHash(undefined)
    setConfirmed(false)
    setActionLabel({
      claim: 'Claim 100 TEST', pause: state.paused ? 'Resume schedules' : 'Pause schedules',
      cancel: 'Cancel ' + planNames[id as 0 | 1].toLowerCase(), approve: 'Approve deposit',
      deposit: 'Deposit TEST', withdraw: 'Withdraw TEST',
    }[action])
    try {
      const wallet = walletClient(provider)
      if (await wallet.getChainId() !== baseSepolia.id) await wallet.switchChain({ id: baseSepolia.id })
      const input = action === 'deposit' || action === 'withdraw' || action === 'approve' ? parseUnits(amount, 18) : 0n
      if (['deposit', 'withdraw', 'approve'].includes(action) && input <= 0n) throw new Error('Enter a positive TEST amount.')
      const data = action === 'claim' ? encodeFunctionData({ abi, functionName: 'claimTestCredit' })
        : action === 'pause' ? encodeFunctionData({ abi, functionName: 'setPaused', args: [!state.paused] })
        : action === 'cancel' ? encodeFunctionData({ abi, functionName: 'cancelPlan', args: [id] })
        : action === 'approve' ? encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [hub, input] })
        : encodeFunctionData({ abi, functionName: action, args: [input] })
      const request = { account, to: action === 'approve' ? state.token : hub, data } as const
      await baseClient.call(request)
      const submitted = await wallet.sendTransaction(request)
      setHash(submitted)
      const receipt = await baseClient.waitForTransactionReceipt({ hash: submitted, timeout: 45_000 })
      if (receipt.status !== 'success') throw new Error('The transaction reverted on Base Sepolia.')
      setConfirmed(true)
      setVersion(value => value + 1)
    } catch (issue) { setError(describe(issue)) } finally { setBusy(false) }
  }

  if (!hub) return <section className="card judge-panel"><h2>Shared vault awaiting deployment</h2>
    <p>The operator needs to connect the Base Sepolia hub before live schedules are available.</p></section>
  const snapshot = state?.snapshot
  const needsSlot = !snapshot || state.paused || snapshot.plans.every(plan => !plan.active)
  const capacityFull = !!state?.capacity && state.capacity[0] >= state.capacity[1] && needsSlot
  const payment = payments[0]
  const skip = skips[0]
  const latestSkip = skip && (!payment || skip.blockNumber > payment.blockNumber
    || (skip.blockNumber === payment.blockNumber && skip.logIndex > payment.logIndex)) ? skip : undefined
  return <>
    <section className="paper-panel judge-panel live-overview">
      <h2>{account ? 'Your payment vault' : 'Connect to Base Sepolia'}</h2>
      <p>{account ? shortAddress(account) + ' · ' + (snapshot ? tokenAmount(snapshot.balance, 18) + ' TEST available' : 'Claim test credit to start')
        : 'Use an Ethereum wallet with Base Sepolia ETH for transaction fees.'}</p>
      {!account && <>
        <div><button className="button primary" disabled={connecting} onClick={connect}>
          {connecting ? 'Waiting for wallet…' : connectionError ? 'Retry wallet connection' : 'Connect wallet'}
        </button></div>
        {connecting && <p role="status">Open your wallet extension and approve the connection request.</p>}
        {connectionError && <p className="error" role="alert">{connectionError}</p>}
      </>}
      {account && !state && !readError && <p role="status">Reading your vault…</p>}
      {state && !state.claimed && <div><button className="button primary" disabled={busy || editing} onClick={() => void send('claim')}>Claim 100 TEST</button></div>}
      {actionLabel && <TransactionMotion action={actionLabel} busy={busy} hash={hash} confirmed={confirmed} error={!!error} />}
      {(error || readError) && <p className="error" role="alert">{error || readError}</p>}
      {state?.capacity && <p>{state.capacity[0].toString()} / {state.capacity[1].toString()} active payers.
        {capacityFull && ' All active slots are in use. You can prepare a paused schedule and resume when a slot opens.'}</p>}
      <p className="live-funding">{operations ? <>
        {fundingStatus(operations)}
        {' Lasna ' + tokenAmount(operations.lasnaReserve, 18) + ' lREACT · Base ' + tokenAmount(operations.baseReserve, 18) + ' ETH.'}
      </> : 'Automation funding could not be verified.'}</p>
    </section>
    {state && snapshot && account && <>
      {latestSkip ? <SettlementMotion key={latestSkip.transactionHash + ':' + latestSkip.logIndex}
        hash={latestSkip.transactionHash} skipped label={planNames[latestSkip.args.planId as 0 | 1] + ' · Skipped · 0 TEST'} />
        : payment && <SettlementMotion key={payment.transactionHash + ':' + payment.logIndex} hash={payment.transactionHash}
          skipped={false} label={planNames[payment.args.planId as 0 | 1] + ' · '
            + tokenAmount(payment.args.amount, 18) + ' TEST paid ' + (payment.args.caughtUp ? 'in catch-up' : 'on time')} />}
      <div className="paper-switch" role="group" aria-label="Vault views">
        {(['schedules', 'activity', 'funds'] as const).map(name =>
          <button type="button" key={name} aria-pressed={view === name} disabled={busy || editing}
            onClick={() => setView(name)}>{name === 'schedules' ? 'Schedules' : name === 'activity' ? 'Activity' : 'Test funds'}</button>)}
      </div>
      <div className="live-schedules" hidden={view !== 'schedules'}>
      <section className="paper-panel judge-panel">
        <h2>{state.paused ? 'Paused schedules' : 'Schedules'}</h2>
        <p>To try catch-up, pause before saving a family schedule. Resume while it is catch-up eligible.</p>
        <div><button className="button" disabled={busy || editing || (capacityFull && state.paused && snapshot.plans.some(plan => plan.active))} onClick={() => void send('pause')}>{state.paused ? 'Resume my schedules' : 'Pause my schedules'}</button></div>
        {snapshot.plans.map(plan => {
          const [slot, due, status] = plan.preview
          const window = paymentWindow(plan.period, plan.grace, plan.catchUpWindow, plan.catchUpRemaining >= plan.amount)
          return <div className="schedule-review" key={plan.id}>
            <strong>{planNames[plan.id]} · {states[status]}</strong>
            {plan.active && due > 0n && <p>{slot === 2n ** 64n - 1n ? 'First period' : 'Period ' + (slot + 1n)}
              {' · Due ' + date(due) + ' · Settlement closes ' + date(due + window)}</p>}
            {plan.active && status === 4 && <p>0 TEST payable for this expired period at Base block {snapshot.blockNumber.toString()}.</p>}
            {plan.active && <button className="button" disabled={busy || editing} onClick={() => void send('cancel', plan.id)}>Cancel {planNames[plan.id].toLowerCase()}</button>}
          </div>
        })}
      </section>
      {!busy && (!capacityFull || state.paused) && <ScheduleEditor key={account} snapshot={snapshot} account={account} sharedHub={hub}
        onSaved={() => setVersion(value => value + 1)} onBusy={setEditing} />}
      </div>
      <section className="paper-panel judge-panel" hidden={view !== 'activity'}>
        <h2>Recent on-chain outcomes</h2>
        {historyError && <p role="status">Payment history is temporarily unavailable.</p>}
        {historyBlock !== undefined && <p>Base blocks {(historyBlock > historyBlocks ? historyBlock - historyBlocks : 0n).toString()}–{historyBlock.toString()}. Latest ten receipts of each kind. <a href={baseExplorer('address', snapshot.address)} target="_blank" rel="noreferrer">Full vault history</a></p>}
        {historyBlock !== undefined && !payments.length && !skips.length && !historyError && <p>No payout or skip receipts found in this range.</p>}
        {payments.map(payment => <p key={payment.transactionHash + ':' + payment.logIndex}>
          {planNames[payment.args.planId as 0 | 1]} · Version {payment.args.version.toString()} · Period {(payment.args.slot + 1n).toString()} · {tokenAmount(payment.args.amount, 18)} TEST · {payment.args.caughtUp ? 'Catch-up' : 'On time'}{' '}
          <a href={baseExplorer('tx', payment.transactionHash)} target="_blank" rel="noreferrer">View payment</a>
        </p>)}
        {skips.map(skip => <p key={skip.transactionHash + ':' + skip.logIndex}>
          {planNames[skip.args.planId as 0 | 1]} · Version {skip.args.version.toString()} · Period {(skip.args.firstSlot + 1n).toString()}
          {skip.args.lastSlot > skip.args.firstSlot && '–' + (skip.args.lastSlot + 1n).toString()} · 0 TEST ·
          {' ' + (['Superseded by a later period', 'Expired', 'Catch-up budget exceeded'][skip.args.reason] ?? 'Skipped')}{' '}
          <a href={baseExplorer('tx', skip.transactionHash)} target="_blank" rel="noreferrer">View skip</a>
        </p>)}
      </section>
      <section className="paper-panel judge-panel" hidden={view !== 'funds'}>
        <h2>Manage test funds</h2>
        <div className="judge-fields"><label>Amount (TEST)<input value={amount} onChange={event => setAmount(event.target.value)} inputMode="decimal" /></label></div>
        <div className="judge-actions">
          <button className="button" disabled={busy || editing} onClick={() => void send('approve')}>Approve deposit</button>
          <button className="button" disabled={busy || editing} onClick={() => void send('deposit')}>Deposit</button>
          <button className="button" disabled={busy || editing} onClick={() => void send('withdraw')}>Withdraw</button>
        </div>
      </section>
    </>}
  </>
}
