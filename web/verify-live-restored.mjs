import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createPublicClient, createWalletClient, erc20Abi, http, parseAbi, zeroAddress } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { baseSepolia } from 'viem/chains'

const deployment = JSON.parse((await readFile(new URL('../broadcast/shared-testnet-recovery-v2.json', import.meta.url), 'utf8')).replace(/^\uFEFF/, ''))
const transport = http('https://base-sepolia-rpc.publicnode.com')
const base = createPublicClient({ chain: baseSepolia, transport })
const lasna = createPublicClient({ transport: http('https://lasna-rpc.rnk.dev/') })
const proxy = '0x476F44b11F5C942c58f4c8E3d0300E5710743585'
const system = '0x8888888888888888888888888888888888888888'
const feeAbi = parseAbi(['function debt(address) view returns (uint256)', 'function reserves(address) view returns (uint256)'])
const hub = { address: deployment.hub, abi: parseAbi([
  'function _CALLBACK_SENDER() view returns (address)',
  'function token() view returns (address)',
  'function vaultOf(address) view returns (address)',
  'function claimTestCredit()',
  'function setPlan(uint8,address,uint128,uint64,uint64,uint64,uint64,uint128)',
  'function cancelPlan(uint8)',
]) }
const [paid] = parseAbi(['event SlotPaid(uint8 indexed planId,uint64 indexed version,uint64 indexed slot,address recipient,uint128 amount,bool caughtUp,uint128 catchUpRemaining)'])
const unit = 10n ** 18n
const amount = 30n * unit
const gas = 100_000_000_000_000n
const keys = join(process.env.LOCALAPPDATA, 'CatchUpPay', 'testnet')
const sponsor = privateKeyToAccount((await readFile(join(keys, 'smoke-wallet.key'), 'utf8')).trim())
const payerKey = generatePrivateKey()
const payer = privateKeyToAccount(payerKey)
const sponsorWallet = createWalletClient({ account: sponsor, chain: baseSepolia, transport })
const signer = createWalletClient({ account: payer, chain: baseSepolia, transport })
const serialize = value => JSON.stringify(value, (_, item) => typeof item === 'bigint' ? String(item) : item, 2) + '\n'

async function funding() {
  const [lasnaBlock, baseBlock] = await Promise.all([lasna.getBlockNumber(), base.getBlockNumber()])
  const read = (client, address, functionName, target, blockNumber) =>
    client.readContract({ address, abi: feeAbi, functionName, args: [target], blockNumber })
  const [lasnaDebt, lasnaReserve, baseDebt, baseReserve] = await Promise.all([
    read(lasna, system, 'debt', deployment.scheduler, lasnaBlock),
    read(lasna, system, 'reserves', deployment.scheduler, lasnaBlock),
    read(base, proxy, 'debt', hub.address, baseBlock),
    read(base, proxy, 'reserves', hub.address, baseBlock),
  ])
  return { lasnaBlock, baseBlock, lasnaDebt, lasnaReserve, baseDebt, baseReserve }
}

if (await base.getChainId() !== 84532 || await lasna.getChainId() !== 5318007 ||
    (await base.readContract({ ...hub, functionName: '_CALLBACK_SENDER' })).toLowerCase() !== deployment.scheduler.toLowerCase()) {
  throw new Error('Unexpected deployment or testnet.')
}
const before = await funding()
if (before.lasnaDebt || before.baseDebt || before.lasnaReserve < unit / 20n || before.baseReserve === 0n) {
  throw new Error('Shared automation funding is not ready.')
}
if (await base.getBalance({ address: sponsor.address }) < gas * 2n) throw new Error('The existing test sponsor has insufficient Base Sepolia gas.')
if (await base.readContract({ ...hub, functionName: 'vaultOf', args: [payer.address] }) !== zeroAddress) {
  throw new Error('Expected an unused payer.')
}
const refill = process.env.CATCHUP_LIVE_REFILL
if (!/^0x[0-9a-fA-F]{64}$/.test(refill ?? '')) throw new Error('Provide the confirmed Lasna refill transaction hash.')
const proofFile = new URL(`../evidence/shared-recovery-v2-live-restored-${refill}.json`, import.meta.url)
const proof = { result: 'in-progress', hub: hub.address, scheduler: deployment.scheduler,
  refill: process.env.CATCHUP_LIVE_REFILL, payer: payer.address, before }
const save = () => writeFile(proofFile, serialize(proof))
await writeFile(join(keys, 'live-restored-' + payer.address + '.key'), payerKey, { mode: 0o600, flag: 'wx' })
await writeFile(proofFile, serialize(proof), { flag: 'wx' })

async function confirm(label, hash) {
  proof[label] = hash
  await save()
  console.log(label, hash)
  const receipt = await base.waitForTransactionReceipt({ hash })
  if (receipt.status !== 'success') throw new Error(label + ' reverted')
  return receipt
}
async function send(label, functionName, args = []) {
  const { request } = await base.simulateContract({ ...hub, functionName, args, account: payer })
  return confirm(label, await signer.writeContract(request))
}

try {
  await confirm('payerFunding', await sponsorWallet.sendTransaction({ to: payer.address, value: gas }))
  await send('claim', 'claimTestCredit')
  proof.vault = await base.readContract({ ...hub, functionName: 'vaultOf', args: [payer.address] })
  const token = await base.readContract({ ...hub, functionName: 'token' })
  const due = (await base.getBlock()).timestamp + 30n
  proof.due = due
  const setup = await send('setup', 'setPlan', [0, payer.address, amount, due, 240n, 90n, 180n, amount])
  proof.nonceAtSetup = await base.getTransactionCount({ address: payer.address, blockNumber: setup.blockNumber })
  const deadline = Date.now() + 150_000
  while (Date.now() < deadline) {
    const logs = await base.getLogs({ address: proof.vault, event: paid, strict: true,
      args: { planId: 0, version: 1n }, fromBlock: setup.blockNumber, toBlock: await base.getBlockNumber() })
    if (!logs.length) {
      await new Promise(resolve => setTimeout(resolve, 4000))
      continue
    }
    const [log] = logs
    const receipt = await base.getTransactionReceipt({ hash: log.transactionHash })
    const balance = address => base.readContract({ address: token, abi: erc20Abi, functionName: 'balanceOf',
      args: [address], blockNumber: log.blockNumber })
    proof.nonceAtPayout = await base.getTransactionCount({ address: payer.address, blockNumber: log.blockNumber })
    if (logs.length !== 1 || log.args.slot !== 0n || log.args.amount !== amount || log.args.caughtUp ||
        log.args.recipient.toLowerCase() !== payer.address.toLowerCase() || receipt.status !== 'success' ||
        receipt.to?.toLowerCase() !== proxy.toLowerCase() || proof.nonceAtPayout !== proof.nonceAtSetup ||
        await balance(payer.address) !== amount || await balance(proof.vault) !== 70n * unit) {
      throw new Error('The callback did not match the expected on-time payment.')
    }
    proof.payout = log.transactionHash
    proof.paidTEST = 30
    await save()
    break
  }
  if (!proof.payout) throw new Error('The first period did not pay within the smoke-test deadline.')
  await send('cleanup', 'cancelPlan', [0])
  proof.after = await funding()
  if (proof.after.lasnaDebt || proof.after.baseDebt) throw new Error('Automation debt returned after the payout.')
  proof.result = 'pass'
} catch (error) {
  proof.result = 'failed'
  proof.error = error.message
  if (proof.setup && !proof.cleanup) {
    const receipt = await base.getTransactionReceipt({ hash: proof.setup }).catch(() => undefined)
    if (receipt?.status === 'success') await send('cleanup', 'cancelPlan', [0]).catch(console.error)
  }
  throw error
} finally {
  await save()
}
