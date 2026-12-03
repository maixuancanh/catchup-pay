import { access, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createPublicClient, createWalletClient, erc20Abi, http, padHex, parseAbi, toHex, zeroAddress } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { baseSepolia } from 'viem/chains'

const readJson = async path => JSON.parse((await readFile(new URL(path, import.meta.url), 'utf8')).replace(/^\uFEFF/, ''))
const mode = process.argv[2] ?? 'within-window'
if (!['within-window', 'after-expiry'].includes(mode)) throw new Error('Use within-window or after-expiry.')
const lateRepair = mode === 'after-expiry'
const release = lateRepair ? 'outage-late-v2' : 'outage-v2'
const interruptedFile = new URL('../evidence/shared-outage-late-v2-interrupted.json', import.meta.url)
const retry = lateRepair && await access(interruptedFile).then(() => true, error => {
  if (error.code === 'ENOENT') return false
  throw error
})
const journal = await readJson('../broadcast/shared-testnet-' + release + '.json')
const primary = await readJson('../broadcast/shared-testnet-recovery-v2.json')
if (!journal.link || journal.callbackFunding || journal.hub === primary.hub || journal.scheduler === primary.scheduler) {
  throw new Error('Expected a linked, separate outage deployment without callback funding.')
}
const transport = http('https://base-sepolia-rpc.publicnode.com')
const base = createPublicClient({ chain: baseSepolia, transport })
const lasna = createPublicClient({ transport: http('https://lasna-rpc.rnk.dev/') })
const omni = '0x8888888888888888888888888888888888888888'
const proxy = '0x476F44b11F5C942c58f4c8E3d0300E5710743585'
const hubAbi = parseAbi([
  'function _CALLBACK_SENDER() view returns (address)',
  'function vaultOf(address) view returns (address)',
  'function token() view returns (address)',
  'function claimTestCredit()',
  'function setPlan(uint8,address,uint128,uint64,uint64,uint64,uint64,uint128)',
  'function cancelPlan(uint8)',
])
const feeAbi = parseAbi([
  'function reserves(address) view returns (uint256)',
  'function debt(address) view returns (uint256)',
  'function depositTo(address) payable',
])
const [paid, skipped] = parseAbi([
  'event SlotPaid(uint8 indexed planId,uint64 indexed version,uint64 indexed slot,address recipient,uint128 amount,bool caughtUp,uint128 catchUpRemaining)',
  'event SlotsSkipped(uint8 indexed planId,uint64 indexed version,uint64 firstSlot,uint64 lastSlot,uint8 reason)',
])
const hub = { address: journal.hub, abi: hubAbi }
const fee = { address: proxy, abi: feeAbi }
const reserves = () => base.readContract({ ...fee, functionName: 'reserves', args: [journal.hub] })
const debt = () => base.readContract({ ...fee, functionName: 'debt', args: [journal.hub] })
const unit = 10n ** 18n
const repairBudget = unit / 2000n
const connection = { chain: baseSepolia, transport }
async function wallet(filename) {
  const key = await readFile(join(process.env.LOCALAPPDATA, 'CatchUpPay', 'testnet', filename), 'utf8')
  return createWalletClient({ ...connection, account: privateKeyToAccount(key.trim()) })
}
const [operator, warmup, payer] = await Promise.all(
  ['smoke-wallet.key', 'expiry-wallet.key', retry ? 'expiry-wallet.key' : 'on-time-wallet.key'].map(wallet))
const payerAddress = payer.account.address
const vaultOf = signer => base.readContract({ ...hub, functionName: 'vaultOf', args: [signer.account.address] })
const token = await base.readContract({ ...hub, functionName: 'token' })
const tokenBalance = (address, blockNumber) => base.readContract({
  address: token, abi: erc20Abi, functionName: 'balanceOf', args: [address], blockNumber,
})
if (await base.getChainId() !== 84532 || await lasna.getChainId() !== 5318007 ||
    (await base.readContract({ ...hub, functionName: '_CALLBACK_SENDER' })).toLowerCase() !== journal.scheduler) {
  throw new Error('Unexpected deployment or network.')
}
if (await reserves() !== 0n) throw new Error('The outage proxy reserve is already funded.')
if (lateRepair) {
  const schedulerReserve = await lasna.readContract({
    address: omni, abi: feeAbi, functionName: 'reserves', args: [journal.scheduler],
  })
  if (schedulerReserve < 12n * unit / 10n) {
    throw new Error('Late recovery needs at least 1.2 lREACT in the Lasna scheduler reserve at setup.')
  }
  if (retry && await debt() === 0n) throw new Error('The retry requires the original unpaid Base proxy debt.')
}
if (await base.getBalance({ address: operator.account.address }) < repairBudget + unit / 10000n) {
  throw new Error('The test operator has insufficient Base Sepolia ETH.')
}
const proofFile = new URL('../evidence/shared-' + release + '.json', import.meta.url)
const proof = { hub: journal.hub, scheduler: journal.scheduler, payer: payerAddress,
  repairOperator: operator.account.address, token, mode, result: 'in-progress' }
const serialize = () => JSON.stringify(proof, (_, value) => typeof value === 'bigint' ? String(value) : value, 2)
await writeFile(proofFile, serialize(), { flag: 'wx' })
const save = () => writeFile(proofFile, serialize())

async function send(label, signer, contract, functionName, args, value) {
  const { request } = await base.simulateContract({ ...contract, account: signer.account, functionName, args, value })
  const hash = await signer.writeContract(request)
  proof[label] = hash
  await save()
  console.log(label, hash)
  const receipt = await base.waitForTransactionReceipt({ hash })
  if (receipt.status !== 'success') throw new Error(label + ' reverted')
  return receipt
}

async function waitFor(read, accept, seconds, explanation) {
  const deadline = Date.now() + seconds * 1000
  do {
    const result = await read()
    if (accept(result)) return result
    await new Promise(resolve => setTimeout(resolve, 3500))
  } while (Date.now() < deadline)
  throw new Error(explanation)
}

const active = []
const amount = 30n * unit
const period = 600n
const grace = 60n
const catchUpWindow = 480n
async function schedule(label, signer, due) {
  const receipt = await send(label, signer, hub, 'setPlan',
    [0, signer.account.address, amount, due, period, grace, catchUpWindow, amount])
  active.push(signer)
  return receipt
}
async function cancel(label, signer) {
  await send(label, signer, hub, 'cancelPlan', [0])
  active.splice(active.indexOf(signer), 1)
}

try {
  if (await debt() === 0n) {
    if (await vaultOf(warmup) === zeroAddress) await send('warmupClaim', warmup, hub, 'claimTestCredit', [])
    await schedule('warmupSchedule', warmup, (await base.getBlock()).timestamp + 30n)
    await waitFor(debt, value => value > 0n, 105, 'The zero-reserve callback did not create proxy debt.')
    await cancel('warmupCancel', warmup)
  }
  if (await vaultOf(payer) !== zeroAddress) throw new Error('Expected a fresh payer on this hub.')
  await send('payerClaim', payer, hub, 'claimTestCredit', [])
  proof.vault = await vaultOf(payer)
  const due = (await base.getBlock()).timestamp + 30n
  proof.due = due
  const setup = await schedule('payerSchedule', payer, due)
  proof.payerNonceAfterSetup = await base.getTransactionCount({ address: payerAddress })
  const lasnaStart = await lasna.getBlockNumber()
  const missed = await waitFor(() => base.getBlock(), block => block.timestamp >= due + 65n,
    145, 'Base did not reach the end of the on-time window.')
  proof.missedBlock = missed.number
  proof.missedTimestamp = missed.timestamp
  proof.proxyDebtBefore = await debt()
  proof.vaultBefore = await tokenBalance(proof.vault, missed.number)
  const requested = await lasna.request({ method: 'eth_getLogs', params: [{
    address: omni, fromBlock: toHex(lasnaStart), toBlock: 'latest',
    topics: ['0xef94dbc611c4b95bf4b8ba34b413972180c2faf26fbb480befacedd83e07b133',
      padHex(toHex(84532), { size: 32 }), padHex(journal.scheduler, { size: 32 }), padHex(journal.hub, { size: 32 })],
  }] })
  proof.requestsDuringOutage = requested.map(log => ({ hash: log.transactionHash, block: log.blockNumber }))
  await save()
  if (!proof.proxyDebtBefore || proof.vaultBefore !== 100n * unit || requested.length === 0) {
    throw new Error('Missing evidence of actual callback requests during a missed period with proxy debt.')
  }
  if (lateRepair) {
    const expired = await waitFor(() => base.getBlock(), block => block.timestamp >= due + catchUpWindow,
      Number(catchUpWindow), 'Base did not reach the catch-up deadline.')
    proof.expiredBlock = expired.number
    proof.expiry = due + catchUpWindow
    proof.vaultAtExpiry = await tokenBalance(proof.vault, expired.number)
    proof.debtAtExpiry = await debt()
    if (proof.vaultAtExpiry !== 100n * unit || proof.debtAtExpiry === 0n) {
      throw new Error('Expected an unpaid vault and callback debt at expiry.')
    }
  }
  const repair = await send('repair', operator, fee, 'depositTo', [journal.hub], repairBudget)
  proof.repairTimestamp = (await base.getBlock({ blockNumber: repair.blockNumber })).timestamp
  proof.proxyDebtAfter = await debt()
  if (proof.proxyDebtAfter !== 0n) throw new Error('Proxy debt remains after the funding transaction.')
  if (lateRepair) {
    const skips = await waitFor(async () => base.getLogs({
      address: proof.vault, event: skipped, strict: true, args: { planId: 0, version: 1n },
      fromBlock: repair.blockNumber, toBlock: await base.getBlockNumber(),
    }), logs => logs.length > 0, Number(period - catchUpWindow), 'No automatic expiry receipt arrived after repair.')
    const [expiry] = skips
    const expiryReceipt = await base.getTransactionReceipt({ hash: expiry.transactionHash })
    proof.expiryCallback = expiry.transactionHash
    proof.expiryCallbackBlock = expiry.blockNumber
    if (skips.length !== 1 || expiry.args.firstSlot !== 0n || expiry.args.lastSlot !== 0n ||
        expiry.args.reason !== 1 || expiryReceipt.to?.toLowerCase() !== proxy.toLowerCase() ||
        proof.repairTimestamp < proof.expiry) {
      throw new Error('Expected Reactive to mark only period zero expired after repair.')
    }
    await save()
  }
  const expectedSlot = lateRepair ? 1n : 0n
  const deliveries = await waitFor(async () => base.getLogs({
    address: proof.vault, event: paid, strict: true, args: { planId: 0, version: 1n },
    fromBlock: setup.blockNumber, toBlock: await base.getBlockNumber(),
  }), logs => logs.some(log => log.args.slot === expectedSlot), lateRepair ? 240 : 140,
  'No automatic payout arrived for the expected period.')
  const delivery = deliveries.find(log => log.args.slot === expectedSlot)
  proof.callback = delivery.transactionHash
  proof.callbackBlock = delivery.blockNumber
  proof.paidSlot = delivery.args.slot
  proof.vaultAfter = await tokenBalance(proof.vault, delivery.blockNumber)
  proof.recipientAfter = await tokenBalance(payerAddress, delivery.blockNumber)
  proof.payerNonceAfterPayout = await base.getTransactionCount({ address: payerAddress })
  const callback = await base.getTransactionReceipt({ hash: delivery.transactionHash })
  if (deliveries.length !== 1 || callback.to?.toLowerCase() !== proxy.toLowerCase() ||
      delivery.args.amount !== amount || delivery.args.caughtUp === lateRepair || proof.recipientAfter !== amount ||
      proof.vaultAfter !== 70n * unit || proof.payerNonceAfterSetup !== proof.payerNonceAfterPayout) {
    throw new Error('Recovered payout does not match the target amount, route, or payer nonce.')
  }
  proof.result = 'pass'
} catch (error) {
  proof.result = 'failed'
  proof.error = error.message
  throw error
} finally {
  await save()
  for (const signer of [...active]) {
    try {
      await cancel(signer === payer ? 'payerCleanup' : 'warmupCleanup', signer)
    } catch (error) {
      console.error('Cleanup failed:', error.message)
      process.exitCode = 1
    }
  }
}
