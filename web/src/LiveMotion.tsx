import { Check, CircleSlash, Landmark, ReceiptText, Wallet } from 'lucide-react'
import type { Hash } from 'viem'
import { baseExplorer } from './chain'

export function TransactionMotion({ action, busy, hash, confirmed, error }: {
  action: string; busy: boolean; hash?: Hash; confirmed: boolean; error?: boolean
}) {
  const phase = confirmed ? 'confirmed' : busy ? (hash ? 'pending' : 'wallet') : error ? 'interrupted' : 'pending'
  const status = confirmed ? 'Confirmed on Base Sepolia'
    : busy ? (hash ? 'Waiting for a Base Sepolia receipt' : 'Preparing transaction · check your wallet for prompts')
      : hash ? 'Confirmation interrupted · check the submitted transaction' : 'Action stopped'
  return <div className="live-motion" data-phase={phase}>
    <div className="live-motion-route" aria-hidden="true">
      <span><Wallet size={19} /> Wallet</span><i />
      <span><Landmark size={19} /> Base Sepolia</span>
    </div>
    <p role="status"><strong>{action}</strong> · {status}</p>
    {hash && <a href={baseExplorer('tx', hash)} target="_blank" rel="noreferrer">View transaction</a>}
  </div>
}

export function SettlementMotion({ hash, label, skipped }: { hash: Hash; label: string; skipped: boolean }) {
  return <div className="live-motion settlement-motion" data-phase={skipped ? 'skipped' : 'settled'}>
    <div className="live-motion-route" aria-hidden="true">
      <span><Landmark size={19} /> Vault</span><i />
      <span>{skipped ? <CircleSlash size={19} /> : <Check size={19} />}{skipped ? 'No transfer' : 'Recipient'}</span>
    </div>
    <p role="status"><strong>{label}</strong></p>
    <a href={baseExplorer('tx', hash)} target="_blank" rel="noreferrer"><ReceiptText size={15} /> View settlement receipt</a>
  </div>
}
