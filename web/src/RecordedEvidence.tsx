import { Link2, RefreshCw } from 'lucide-react'
import { useState } from 'react'
import { baseExplorer, shortAddress, tokenAmount } from './chain'
import { checkReceipt, readRecordedBalances, receiptStages, type ReceiptStatus } from './evidence'
import { ExplorerLink, message, SectionTitle } from './Display'

export function Evidence() {
  const [checking, setChecking] = useState(false)
  const [results, setResults] = useState<ReceiptStatus[]>([])
  const [recorded, setRecorded] = useState<Awaited<ReturnType<typeof readRecordedBalances>>>()
  const [balanceError, setBalanceError] = useState('')
  const available = receiptStages.some(stage => stage.hash)

  async function verify() {
    setChecking(true)
    setBalanceError('')
    setRecorded(undefined)
    try {
      const receipts = await Promise.all(receiptStages.map(checkReceipt))
      setResults(receipts)
      setRecorded(await readRecordedBalances(receipts))
    } catch (error) {
      setBalanceError(message(error))
    } finally {
      setChecking(false)
    }
  }

  return <section id="receipts" className="card evidence">
    <SectionTitle icon={<Link2 size={20} />} title="Transaction receipts"
      description={available ? 'Recorded transactions from Base Sepolia and Lasna.' : 'No testnet transactions have been attached to this replay.'}
      trailing={available && <button className="button" onClick={verify} disabled={checking}><RefreshCw size={15} />{checking ? 'Checking…' : 'Check receipts and balances'}</button>} />
    <ol className="receipt-list">
      {receiptStages.map((stage, index) => <li key={stage.key}>
        <div className="receipt-network"><span className={'network-dot ' + (stage.network === 'Lasna' ? 'lasna' : '')} />{stage.network}</div>
        <strong>{stage.label}</strong>
        <div className="receipt-result" aria-live="polite">
          {stage.url && stage.hash ? <ExplorerLink url={stage.url} label={'View ' + stage.label + ' transaction'}>{shortAddress(stage.hash)}</ExplorerLink> : 'No hash recorded'}
          {results[index] && stage.hash && <span>{results[index].status}{results[index].block !== undefined && ' · Block ' + results[index].block}</span>}
        </div>
      </li>)}
    </ol>
    {balanceError && <p className="error receipt-balance" role="alert">{balanceError}</p>}
    {recorded && <table className="receipt-balance" aria-label="Recorded Base Sepolia balances">
      <caption>Historical Base Sepolia balances ({recorded.symbol})</caption>
      <thead><tr><th scope="col">Account</th><th scope="col">Before<small>Block {String(recorded.before)}</small></th><th scope="col">Callback<small>Block {String(recorded.callback)}</small></th><th scope="col">Follow-up<small>Block {String(recorded.after)}</small></th></tr></thead>
      <tbody>{recorded.balances.map(row => <tr key={row.address}>
        <th scope="row"><ExplorerLink url={baseExplorer('address', row.address)}>{row.label}</ExplorerLink></th>
        {row.values.map((value, index) => <td key={index}>{tokenAmount(value, recorded.decimals)}</td>)}
      </tr>)}</tbody>
    </table>}
  </section>
}

