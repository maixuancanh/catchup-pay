import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createPublicClient, createWalletClient, erc20Abi, http, parseAbi, zeroAddress } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { baseSepolia } from 'viem/chains'

if (!process.env.LOCALAPPDATA) throw new Error('LOCALAPPDATA is required.')
const directory = join(process.env.LOCALAPPDATA, 'CatchUpPay', 'testnet')
await mkdir(directory, { recursive: true })
const transport = http('https://base-sepolia-rpc.publicnode.com')
const client = createPublicClient({ chain: baseSepolia, transport })
const scenarios = [
  { name: 'catch-up', filename: 'smoke-wallet.key', expected: 30n },
  { name: 'expired', filename: 'expiry-wallet.key', expected: 0n },
  { name: 'on-time', filename: 'on-time-wallet.key', expected: 30n },
]
const unit = 10n ** 18n
const gasPerWallet = 150_000_000_000_000n
const json = data => JSON.stringify(data, (_, value) => typeof value === 'bigint' ? String(value) : value, 2)

for (const scenario of scenarios) {
  const path = join(directory, scenario.filename)
  try {
    await writeFile(path, generatePrivateKey(), { mode: 0o600, flag: 'wx' })
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
  }
  const account = privateKeyToAccount((await readFile(path, 'utf8')).trim())
  scenario.wallet = createWalletClient({ account, chain: baseSepolia, transport })
  scenario.balance = await client.getBalance({ address: account.address })
  scenario.proof = { case: scenario.name, payer: account.address, expectedTEST: scenario.expected }
}
console.log(json(scenarios.map(({ proof, balance }) => ({ ...proof, baseSepoliaWei: balance }))))
const fundOnly = process.argv.includes('--fund-only')
if (!fundOnly && !process.argv.includes('--run')) process.exit(0)

if (await client.getChainId() !== baseSepolia.id) throw new Error('Wrong RPC chain.')
const [sponsor, ...recipients] = scenarios
const topUps = recipients.filter(scenario => scenario.balance < gasPerWallet)
if (sponsor.balance < gasPerWallet * BigInt(1 + topUps.length) + 50_000_000_000_000n) {
  throw new Error('Fund the first test wallet with Base Sepolia ETH before starting.')
}

async function fund({ proof }) {
  const hash = await sponsor.wallet.sendTransaction({ to: proof.payer, value: gasPerWallet })
  console.log(proof.case, 'gasFunding', hash)
  const receipt = await client.waitForTransactionReceipt({ hash })
  if (receipt.status !== 'success') throw new Error('Gas funding reverted.')
  return hash
}

if (fundOnly) {
  for (const scenario of topUps) await fund(scenario)
  process.exit(0)
}

const readJson = async path => JSON.parse((await readFile(new URL(path, import.meta.url), 'utf8')).replace(/^\uFEFF/, ''))
const journal = await readJson('../broadcast/shared-testnet-recovery-v2.json')
const evidence = await readJson('../evidence/shared-recovery-v2-deployment.json')
if (!['pass', 'above-target'].includes(evidence.idle.status) || evidence.hub !== journal.hub) {
  throw new Error('Complete the two-hour idle measurement for this hub first.')
}

const abi = parseAbi([
  'function vaultOf(address payer) view returns (address)',
  'function token() view returns (address)',
  'function claimTestCredit()',
  'function setPaused(bool)',
  'function setPlan(uint8,address,uint128,uint64,uint64,uint64,uint64,uint128)',
  'function cancelPlan(uint8)',
])
const events = parseAbi([
  'event SlotPaid(uint8 indexed planId,uint64 indexed version,uint64 indexed slot,address recipient,uint128 amount,bool caughtUp,uint128 catchUpRemaining)',
  'event SlotsSkipped(uint8 indexed planId,uint64 indexed version,uint64 firstSlot,uint64 lastSlot,uint8 reason)',
  'event Transfer(address indexed from,address indexed to,uint256 value)',
])
const [paid, skipped, transfer] = events
const contract = { address: journal.hub, abi }
const vaultOf = payer => client.readContract({ ...contract, functionName: 'vaultOf', args: [payer] })
for (const { proof } of scenarios) {
  if (await vaultOf(proof.payer) !== zeroAddress) throw new Error('A test wallet already has a vault. Inspect the previous proof.')
}
const token = await client.readContract({ ...contract, functionName: 'token' })
const balanceOf = (address, blockNumber) => client.readContract({
  address: token, abi: erc20Abi, functionName: 'balanceOf', args: [address], blockNumber,
})
const proofFile = new URL('../evidence/shared-recovery-v2-auto-matrix.json', import.meta.url)
const report = { release: journal.release, hub: journal.hub, scheduler: journal.scheduler,
  mechanism: 'User pauses and resumes schedules on live testnet', token, cases: scenarios.map(s => s.proof) }
await writeFile(proofFile, json(report), { flag: 'wx' })
const save = () => writeFile(proofFile, json(report))

async function confirm(proof, label, hash) {
  proof[label] = hash
  await save()
  console.log(proof.case, label, hash)
  const receipt = await client.waitForTransactionReceipt({ hash })
  if (receipt.status !== 'success') throw new Error(label + ' reverted')
  return receipt
}

async function send({ wallet, proof }, label, functionName, args) {
  const { request } = await client.simulateContract({
    ...contract, account: wallet.account, functionName, args,
  })
  return confirm(proof, label, await wallet.writeContract(request))
}

async function waitUntil(target) {
  const abortAt = Date.now() + 8 * 60_000
  for (;;) {
    const block = await client.getBlock()
    if (block.timestamp >= target) return block
    if (Date.now() >= abortAt) throw new Error('Timed out waiting for the Base Sepolia block timestamp.')
    await new Promise(resolve => setTimeout(resolve, 3500))
  }
}

for (const scenario of topUps) {
  scenario.proof.gasFunding = await fund(scenario)
  await save()
}
for (const scenario of scenarios) {
  await send(scenario, 'claim', 'claimTestCredit', [])
  scenario.proof.vault = await vaultOf(scenario.proof.payer)
  if (scenario !== scenarios[2]) await send(scenario, 'pause', 'setPaused', [true])
}
const due = (await client.getBlock()).timestamp + 120n
const amount = 30n * unit
report.due = due
report.catchUpCloses = due + 120n
report.nextPeriod = due + 240n
const activePlans = []
try {
  for (const scenario of scenarios) {
    const setup = await send(scenario, 'setup', 'setPlan',
      [0, scenario.proof.payer, amount, due, 240n, 60n, 120n, amount])
    scenario.proof.setupBlock = setup.blockNumber
    activePlans.push([scenario, 0])
  }
  await send(sponsor, 'serviceSetup', 'setPlan',
    [1, scenarios[1].proof.payer, 20n * unit, due, 240n, 60n, 0n, 0n])
  activePlans.push([sponsor, 1])
  await send(sponsor, 'serviceCancel', 'cancelPlan', [1])
  activePlans.pop()

  await waitUntil(due + 64n)
  await send(sponsor, 'resume', 'setPaused', [false])
  await waitUntil(due + 122n)
  await send(scenarios[1], 'resume', 'setPaused', [false])
  const observed = await waitUntil(due + 170n)
  if (observed.timestamp >= report.nextPeriod) throw new Error('Observation crossed into the second period.')
  for (const scenario of scenarios) {
    const { proof, expected, name } = scenario
    const range = { fromBlock: proof.setupBlock, toBlock: observed.number }
    const [payments, skips, transfers] = await Promise.all([
      client.getLogs({ ...range, address: proof.vault, event: paid, strict: true }),
      client.getLogs({ ...range, address: proof.vault, event: skipped, strict: true }),
      client.getLogs({ ...range, address: token, event: transfer, args: { from: proof.vault }, strict: true }),
    ])
    proof.observedBlock = observed.number
    proof.payouts = payments.map(log => ({ hash: log.transactionHash, ...log.args }))
    proof.skips = skips.map(log => ({ hash: log.transactionHash, ...log.args }))
    proof.transfers = transfers.map(log => ({ hash: log.transactionHash, ...log.args }))
    proof.vaultBalanceWei = await balanceOf(proof.vault, observed.number)
    const payment = payments[0]?.args
    const moved = transfers[0]?.args
    proof.passed = proof.vaultBalanceWei === (100n - expected) * unit && (expected === 0n
      ? payments.length === 0 && transfers.length === 0 && skips.some(({ args }) =>
        args.planId === 0 && args.version === 1n && args.firstSlot === 0n && args.reason === 1)
      : payments.length === 1 && transfers.length === 1 && payment.planId === 0 &&
        payment.version === 1n && payment.slot === 0n && payment.amount === amount &&
        payment.recipient.toLowerCase() === proof.payer.toLowerCase() &&
        payment.caughtUp === (name === 'catch-up') &&
        transfers[0].transactionHash === payments[0].transactionHash &&
        moved.value === amount && moved.to.toLowerCase() === proof.payer.toLowerCase())
    await save()
  }
  if (report.cases.some(testCase => !testCase.passed)) throw new Error('The matrix contains a failed test.')
} finally {
  for (const [scenario, plan] of activePlans) {
    try {
      await send(scenario, 'cleanupPlan' + plan, 'cancelPlan', [plan])
    } catch (error) {
      scenario.proof.cleanupError = error.message
      await save()
      process.exitCode = 1
    }
  }
}
