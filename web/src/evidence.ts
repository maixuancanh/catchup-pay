import { baseClient, baseExplorer, lasnaClient } from './chain'
import { erc20Abi, getAddress, isAddress, type Hash } from 'viem'

const sources = import.meta.glob('../../evidence/loops.json', { eager: true, import: 'default' })
const evidence = sources['../../evidence/loops.json'] as Record<string, unknown> | undefined

const stages = [
  { key: 'cancel', network: 'Base Sepolia', label: 'Service cancellation' },
  { key: 'origin', network: 'Lasna', label: 'Recovery tick' },
  { key: 'reaction', network: 'Lasna', label: 'Scheduler reaction' },
  { key: 'callback', network: 'Base Sepolia', label: 'Vault callback' },
  { key: 'repeatedCallback', network: 'Base Sepolia', label: 'Repeat callback' },
] as const

function getHash(entry: unknown): Hash | undefined {
  const candidate = typeof entry === 'object' && entry !== null && 'hash' in entry ? entry.hash : entry
  return typeof candidate === 'string' && /^0x[0-9a-f]{64}$/i.test(candidate) ? candidate as Hash : undefined
}

export const receiptStages = stages.map(stage => {
  const hash = getHash(evidence?.[stage.key])
  const url = hash && (stage.network === 'Lasna' ? 'https://lasna.reactscan.net/tx/' + hash : baseExplorer('tx', hash))
  return { ...stage, hash, url }
})

export type ReceiptStatus = { status: string; block?: bigint }

export async function checkReceipt(stage: typeof receiptStages[number]): Promise<ReceiptStatus> {
  if (!stage.hash) return { status: 'No transaction recorded' }
  const lasna = stage.network === 'Lasna'
  const client = lasna ? lasnaClient : baseClient
  try {
    const chain = await client.getChainId()
    if (chain !== (lasna ? 5318007 : 84532)) return { status: 'Unexpected RPC network' }
    const receipt = await client.getTransactionReceipt({ hash: stage.hash })
    return { status: receipt.status === 'success' ? 'Success' : 'Reverted', block: receipt.blockNumber }
  } catch {
    return { status: 'Receipt unavailable' }
  }
}

function evidenceAddress(key: 'vault' | 'token' | 'family' | 'service') {
  const value = evidence?.[key]
  if (typeof value !== 'string' || !isAddress(value, { strict: false })) {
    throw new Error('Recorded ' + key + ' address is unavailable.')
  }
  return getAddress(value)
}

function evidenceBlock(key: 'beforeBlock' | 'afterBlock') {
  const value = evidence?.[key]
  if ((typeof value === 'string' && /^\d+$/.test(value)) ||
    (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0)) {
    return BigInt(value)
  }
  throw new Error('Recorded ' + key + ' is unavailable.')
}

export async function readRecordedBalances(receipts: ReceiptStatus[]) {
  const callback = receipts[receiptStages.findIndex(stage => stage.key === 'callback')]
  if (callback?.status !== 'Success' || callback.block === undefined) {
    throw new Error('The recovery callback receipt is required to read historical balances.')
  }
  const repeatedIndex = receiptStages.findIndex(stage => stage.key === 'repeatedCallback')
  const repeated = receipts[repeatedIndex]
  const callbackBlock = callback.block
  const before = evidenceBlock('beforeBlock')
  const after = receiptStages[repeatedIndex].hash ? repeated?.block : evidenceBlock('afterBlock')
  if (after === undefined || before >= callbackBlock || callbackBlock >= after) {
    throw new Error('Historical balance blocks are missing or out of order.')
  }
  const holders = [
    { label: 'Vault', address: evidenceAddress('vault') },
    { label: 'Family', address: evidenceAddress('family') },
    { label: 'Service', address: evidenceAddress('service') },
  ]
  const contract = { address: evidenceAddress('token'), abi: erc20Abi } as const
  const [decimals, symbol, balances] = await Promise.all([
    baseClient.readContract({ ...contract, functionName: 'decimals', blockNumber: callbackBlock }),
    baseClient.readContract({ ...contract, functionName: 'symbol', blockNumber: callbackBlock }),
    Promise.all(holders.map(async holder => ({
      ...holder,
      values: await Promise.all([before, callbackBlock, after].map(blockNumber =>
        baseClient.readContract({ ...contract, functionName: 'balanceOf', args: [holder.address], blockNumber }))),
    }))),
  ])
  return { decimals, symbol, balances, before, callback: callbackBlock, after }
}
