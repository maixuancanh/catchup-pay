import * as AlertDialog from '@radix-ui/react-alert-dialog'
import { Activity, Check, Info, RefreshCw, ShieldCheck, Wallet, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { getAddress, type Address, type Hash } from 'viem'
import {
  baseExplorer, cancelPlan, injectedProvider, planNames, readRecentPayments, readVault,
  shortAddress, tokenAmount, walletClient, vaultAddress, type PlanId, type VaultSnapshot,
} from './chain'
import { loadSetup, PersonalSetup, SchedulerStatus } from './JudgeTools'
import { paymentWindow, ScheduleEditor } from './ScheduleEditor'
import { setupSteps, type Setup } from './setup'
import deployment from '../../evidence/deployment.json'
import type { Reviewer } from './reviewer'
import { ExplorerLink, message, PlanCard, SectionTitle, Stat } from './Display'
import { Evidence } from './RecordedEvidence'

const previewLabels = [
  'Inactive', 'Not due', 'On-time payment eligible', 'Catch-up eligible', 'Expired',
  'Catch-up budget too low', 'Paid', 'Skipped', 'Insufficient vault balance', 'Waiting for higher-priority payment',
]

function hours(seconds: bigint) {
  return seconds % 86400n === 0n ? String(seconds / 86400n) + ' d'
    : seconds % 3600n === 0n ? String(seconds / 3600n) + ' h'
      : seconds % 60n === 0n ? String(seconds / 60n) + ' min' : String(seconds) + ' s'
}

function scheduleTime(timestamp: bigint) {
  const date = new Date(Number(timestamp) * 1000)
  return Number.isNaN(date.getTime()) ? 'Timestamp ' + timestamp : date.toLocaleString()
}

function RecentPayments({ snapshot }: { snapshot: VaultSnapshot }) {
  const [payments, setPayments] = useState<Awaited<ReturnType<typeof readRecentPayments>>>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let current = true
    readRecentPayments(snapshot.address, snapshot.blockNumber).then(result => {
      if (current) { setPayments(result); setFailed(false) }
    }).catch(() => {
      if (current) setFailed(true)
    })
    return () => { current = false }
  }, [snapshot.address, snapshot.blockNumber])

  return <section className="card judge-panel">
    <h2>Recent on-chain payments</h2>
    <p>Last 2,000 Base Sepolia blocks. Refresh the vault after a payment is due.</p>
    {failed ? <p role="status">Payment history unavailable. Refresh to retry.</p> : payments?.length ? <ul className="timeline">
      {payments.map(payment => <li key={payment.transactionHash + ':' + payment.logIndex}>
        <span className="timeline-dot green" />
        <div><h3>{planNames[payment.args.planId as PlanId]} · Period {String(payment.args.slot + 1n)}</h3>
          <p>{tokenAmount(payment.args.amount, snapshot.decimals)} {snapshot.symbol} · {payment.args.caughtUp ? 'Catch-up' : 'On time'}</p></div>
        <ExplorerLink url={baseExplorer('tx', payment.transactionHash)}>View payment</ExplorerLink>
      </li>)}
    </ul> : <p role="status">{payments ? 'No payments in this block range.' : 'Reading payment events…'}</p>}
  </section>
}

export function Live({ reviewer }: { reviewer?: Reviewer }) {
  const [loadedSnapshot, setSnapshot] = useState<VaultSnapshot>()
  const [refreshKey, setRefreshKey] = useState(0)
  const [reading, setReading] = useState(Boolean(vaultAddress))
  const [readError, setReadError] = useState('')
  const [account, setAccount] = useState<Address | undefined>(reviewer?.account)
  const connectedAccount = useRef<Address | undefined>(undefined)
  const [connecting, setConnecting] = useState(false)
  const [walletError, setWalletError] = useState('')
  const [cancelId, setCancelId] = useState<PlanId>()
  const [pending, setPending] = useState(false)
  const [transaction, setTransaction] = useState<{ hash: Hash; status: string }>()
  const [cancelError, setCancelError] = useState('')
  const [setup, setSetup] = useState<Setup>({ step: 0 })
  const [showSetup, setShowSetup] = useState(false)
  const [savingSchedule, setSavingSchedule] = useState(false)
  const personal = setup.step === setupSteps.length
  const address = reviewer?.vault ?? (personal ? setup.vault : vaultAddress)
  const scheduler = reviewer?.scheduler ?? (personal ? setup.scheduler
    : address?.toLowerCase() === deployment.vault.toLowerCase() ? deployment.reactive as Address : undefined)
  const snapshot = loadedSnapshot?.address === address ? loadedSnapshot : undefined

  useEffect(() => {
    if (!address) return
    let current = true
    setReading(true)
    readVault(address).then(result => {
      if (!current) return
      setSnapshot(result)
      setReadError('')
    }).catch(error => {
      if (current) setReadError(message(error))
    }).finally(() => {
      if (current) setReading(false)
    })
    return () => { current = false }
  }, [address, refreshKey])

  function selectAccount(next: Address | undefined) {
    connectedAccount.current = next
    setSetup(next ? loadSetup(next) : { step: 0 })
    setAccount(next)
  }

  useEffect(() => {
    if (reviewer) return
    const provider = injectedProvider()
    const onAccountsChanged = (accounts: string[]) => {
      selectAccount(accounts.length ? getAddress(accounts[0]) : undefined)
      setWalletError('')
    }
    provider?.on?.('accountsChanged', onAccountsChanged)
    return () => provider?.removeListener?.('accountsChanged', onAccountsChanged)
  }, [reviewer])

  function refresh() {
    setReading(true)
    setRefreshKey(value => value + 1)
  }

  async function connect() {
    const provider = injectedProvider()
    setWalletError('')
    if (!provider) {
      setWalletError('Open this page in a browser with an Ethereum wallet installed.')
      return
    }
    setConnecting(true)
    try {
      const [address] = await walletClient(provider).requestAddresses()
      selectAccount(address)
    } catch (error) {
      setWalletError(message(error))
    } finally {
      setConnecting(false)
    }
  }

  async function confirmCancel() {
    const provider = reviewer?.provider ?? injectedProvider()
    const plan = snapshot?.plans.find(item => item.id === cancelId)
    if (!provider || !account || !address || !plan || pending) return
    setPending(true)
    setCancelError('')
    setTransaction(undefined)
    try {
      const hash = await cancelPlan(provider, address, plan.id, account, plan.version, submitted => {
        setTransaction({ hash: submitted, status: 'Cancellation submitted' })
      })
      setTransaction({ hash, status: 'Cancellation included on Base Sepolia' })
      setCancelId(undefined)
      refresh()
    } catch (error) {
      setCancelError(message(error))
    } finally {
      setPending(false)
    }
  }

  if (!address) return <section className="card live-empty">
    <div className="icon-box family"><Wallet size={23} /></div>
    <h2>Live vault to be configured</h2>
    <p>Set <code>VITE_BASE_SEPOLIA_VAULT</code> to a deployed CatchUp Pay vault address to load live balances and owner controls.</p>
  </section>

  const owner = !!snapshot && account?.toLowerCase() === snapshot.owner.toLowerCase()
  const catchUpMax = snapshot?.plans.reduce((total, plan) =>
    plan.active && plan.catchUpWindow > 0n && plan.catchUpRemaining >= plan.amount ? total + plan.amount : total, 0n)
  const amount = (value: bigint) => tokenAmount(value, snapshot?.decimals ?? 18)
  const selectedPlan = snapshot?.plans.find(plan => plan.id === cancelId)
  const selectedMax = selectedPlan && selectedPlan.catchUpWindow > 0n && selectedPlan.catchUpRemaining >= selectedPlan.amount
    ? selectedPlan.amount : 0n

  return <>
    <div className="notice live-notice">
      <Info size={16} /><span>{snapshot ? 'Base Sepolia · Block ' + snapshot.blockNumber.toLocaleString() : 'Base Sepolia · Awaiting vault read'}</span>
      <ExplorerLink url={baseExplorer('address', address)}>Vault contract</ExplorerLink>
      <button className="button" disabled={reading} onClick={refresh}><RefreshCw size={15} />{reading ? 'Reading…' : 'Refresh'}</button>
    </div>
    <section className="card wallet-section">
      <SectionTitle icon={<Wallet size={20} />} title={reviewer ? 'Reviewer vault' : personal ? 'Personal vault' : 'Testnet wallet'}
        description={reviewer ? 'Actions use the funded reviewer wallet and create real testnet transactions.' : account ? shortAddress(account) + (owner ? ' · Vault owner' : ' · Recorded vault open for inspection') : 'Connect to manage your schedules or set up a personal vault.'}
        trailing={!reviewer && <button className="button primary" disabled={connecting || pending || savingSchedule} onClick={connect}><Wallet size={16} />{connecting ? 'Connecting…' : account ? 'Wallet accounts' : 'Connect wallet'}</button>} />
      {walletError && <p className="error" role="alert">{walletError}</p>}
      {transaction && <p className="status-line" role="status">{transaction.status} <ExplorerLink url={baseExplorer('tx', transaction.hash)}>View transaction</ExplorerLink></p>}
      {!reviewer && account && !personal && !showSetup && <button className="button" onClick={() => setShowSetup(true)}>{setup.step || setup.pending ? 'Continue personal setup' : 'Set up my own vault'}</button>}
    </section>
    {reviewer && <section className="card judge-panel">
      <h2>Run a live recovery</h2>
      <ol>
        <li>Pause monitoring and save the family and service presets below.</li>
        <li>Cancel the service schedule. Refresh until the family schedule shows Catch-up eligible.</li>
        <li>Resume monitoring before the family deadline, then open the new payment in Recent on-chain payments.</li>
      </ol>
    </section>}
    {!reviewer && account && (showSetup || personal) && <PersonalSetup key={account} account={account} state={setup}
      onChange={next => { if (connectedAccount.current === account) setSetup(next) }} />}
    {scheduler && <SchedulerStatus key={address} scheduler={scheduler} vault={address} refreshKey={refreshKey} owner={owner ? account : undefined} reviewerProvider={reviewer?.provider} />}
    {readError && <p className="error" role="alert">{snapshot && 'Showing the previous block. '}{readError}</p>}
    {!snapshot && reading && <p className="status-line" role="status">Reading balances and payment schedules…</p>}
    {owner && account && snapshot && <ScheduleEditor key={address + account} account={account} snapshot={snapshot} onSaved={refresh} onBusy={setSavingSchedule} reviewerProvider={reviewer?.provider} />}
    {snapshot && <>
      <div className="stats card" aria-label="Live token balances">
        <Stat title="Vault balance" amount={amount(snapshot.balance)} unit={snapshot.symbol} detail="Available to pay" />
        <Stat title="Family wallet balance" amount={snapshot.recipientBalances[0] === null ? '—' : amount(snapshot.recipientBalances[0])} unit={snapshot.symbol} detail="All token activity" />
        <Stat title="Service wallet balance" amount={snapshot.recipientBalances[1] === null ? '—' : amount(snapshot.recipientBalances[1])} unit={snapshot.symbol} detail="All token activity" />
        <Stat title="Maximum catch-up" amount={amount(catchUpMax ?? 0n)} unit={snapshot.symbol} detail="For one recovery tick under these plans" />
      </div>
      <section>
        <SectionTitle icon={<ShieldCheck size={20} />} title="Payment schedules" description="The vault checks family allowance first." />
        <div className="live-plans">
          {snapshot.plans.map(plan => {
            const configured = plan.version > 0n
            const receivesCatchUp = configured && plan.catchUpWindow > 0n
            const [slot, due, state] = plan.preview
            const dueTime = state === 1 ? plan.start : due
            const window = paymentWindow(plan.period, plan.grace, plan.catchUpWindow, plan.catchUpRemaining >= plan.amount)
            const deadline = plan.active && dueTime > 0n
              ? scheduleTime(dueTime + window) : configured ? hours(window) + ' from due time' : '—'
            return <PlanCard key={plan.id} id={plan.id} active={plan.active} amount={configured ? amount(plan.amount) : '—'} unit={snapshot.symbol}
              recipient={configured ? <ExplorerLink url={baseExplorer('address', plan.recipient)}>{shortAddress(plan.recipient)}</ExplorerLink> : 'Unconfigured'}
              policy={configured ? receivesCatchUp ? 'Latest due period only' : 'On-time only' : '—'}
              deadline={deadline}
              remaining={configured ? amount(plan.catchUpRemaining) + ' ' + snapshot.symbol : '—'}>
              <div className="plan-footer">
                <div><span className="preview-state">{previewLabels[state] ?? 'Unknown status'}</span>
                  {plan.active && dueTime > 0n && <span className="preview-date">Period {String(state === 1 ? 1n : slot + 1n)} · Due {scheduleTime(dueTime)}</span>}
                </div>
                {plan.active && owner && <button className="button" disabled={reading || !!readError || pending || savingSchedule} onClick={() => {
                  setCancelError('')
                  setCancelId(plan.id)
                }}>Cancel schedule</button>}
              </div>
            </PlanCard>
          })}
        </div>
      </section>
      <RecentPayments key={address} snapshot={snapshot} />
    </>}
    <Evidence />
    <AlertDialog.Root open={cancelId !== undefined} onOpenChange={open => { if (!open && !pending) setCancelId(undefined) }}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="dialog-overlay" />
        <AlertDialog.Content className="dialog">
          <AlertDialog.Title>Cancel {cancelId !== undefined && planNames[cancelId].toLowerCase()}?</AlertDialog.Title>
          <AlertDialog.Description>While active, this schedule can pay up to {amount(selectedMax)} {snapshot?.symbol} per catch-up tick under its current budget. After your cancellation is included on Base Sepolia, the vault rejects pending payments for this version. Earlier transfers stay recorded.</AlertDialog.Description>
          {cancelError && <p className="error" role="alert">{cancelError}</p>}
          {pending && <p role="status">{transaction ? transaction.status : 'Waiting for your wallet…'}</p>}
          <div className="dialog-actions">
            <AlertDialog.Cancel asChild><button className="button" disabled={pending}><X size={16} />Keep schedule</button></AlertDialog.Cancel>
            <button className="button danger" onClick={confirmCancel} disabled={pending}>{pending ? 'Waiting…' : reviewer ? 'Cancel on Base Sepolia' : 'Confirm in wallet'}</button>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  </>
}

