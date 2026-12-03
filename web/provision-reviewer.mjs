import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { createPublicClient, createWalletClient, erc20Abi, formatEther, http, parseAbi, parseEther } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { loadEnv } from 'vite'
import { baseSepolia } from 'viem/chains'
import { lasna, proxy, system } from './reviewer-server.mjs'

const envFile = '.env.local'
const journal = '.env.reviewer-journal.local'
const environment = () => loadEnv('development', process.cwd(), 'CATCHUP_REVIEW_')

function write(path, data) {
  writeFileSync(path + '.tmp', data, { mode: 0o600 })
  renameSync(path + '.tmp', path)
}

function addEnv(values) {
  const previous = existsSync(envFile) ? readFileSync(envFile, 'utf8') : ''
  const keys = new Set(Object.keys(values))
  const kept = previous.split(/\r?\n/).filter(line => !keys.has(line.split('=', 1)[0].trim()))
  write(envFile, [...kept, ...Object.entries(values).map(([key, value]) => key + '=' + value)].join('\n').trim() + '\n')
}

async function main() {
  const deploy = process.argv.includes('--deploy')
  if (!deploy && !process.argv.includes('--address')) throw new Error('Use --address or --deploy.')
  if (!environment().CATCHUP_REVIEW_KEY) {
    if (existsSync(journal)) throw new Error('Restore the reviewer signer before continuing.')
    addEnv({ CATCHUP_REVIEW_KEY: generatePrivateKey(), CATCHUP_REVIEW_CODE: randomBytes(18).toString('base64url') })
  }
  const account = privateKeyToAccount(environment().CATCHUP_REVIEW_KEY)
  console.log('Reviewer wallet:', account.address)
  const clients = [lasna, baseSepolia].map(chain => {
    const rpc = chain.id === lasna.id ? lasna.rpcUrls.default.http[0] : 'https://base-sepolia-rpc.publicnode.com'
    return { read: createPublicClient({ chain, transport: http(rpc) }),
      send: createWalletClient({ account, chain, transport: http(rpc) }) }
  })
  const [reactive, base] = clients
  const [reactBalance, baseBalance] = await Promise.all(clients.map(async ({ read }) => {
    if (await read.getChainId() !== read.chain.id) throw new Error('Unexpected testnet RPC.')
    return read.getBalance({ address: account.address })
  }))
  console.log('Balances:', formatEther(reactBalance), 'lREACT and', formatEther(baseBalance), 'Base Sepolia ETH')
  if (!deploy) return
  const state = existsSync(journal) ? JSON.parse(readFileSync(journal, 'utf8')) : { owner: account.address, step: 0 }
  if (state.owner !== account.address) throw new Error('Signer differs from the deployment journal.')
  if (!state.step && !state.pending && (reactBalance < parseEther('2.5') || baseBalance < parseEther('0.01'))) {
    throw new Error('Fund the reviewer wallet with 2.5 lREACT and 0.01 Base Sepolia ETH.')
  }
  const { CatchUpReactive, DemoToken, CatchUpVault } = JSON.parse(readFileSync('src/creation-bytecode.json', 'utf8'))
  const deposit = (wallet, address, recipient, value) => wallet.writeContract({ address,
    abi: parseAbi(['function depositTo(address) payable']), functionName: 'depositTo', args: [recipient], value: parseEther(value), type: 'legacy' })
  const supply = parseEther('100')
  const queue = [
    [reactive, 'scheduler', () => reactive.send.deployContract({ abi: parseAbi(['constructor(address)']), bytecode: CatchUpReactive, args: [account.address], type: 'legacy' })],
    [reactive, null, () => deposit(reactive.send, system, state.scheduler, '1.5')],
    [base, 'token', () => base.send.deployContract({ abi: parseAbi(['constructor(address,uint256)']), bytecode: DemoToken, args: [account.address, supply] })],
    [base, 'vault', () => base.send.deployContract({ abi: parseAbi(['constructor(address,address,address,address) payable']), bytecode: CatchUpVault,
      args: [state.token, account.address, proxy, state.scheduler] })],
    [base, null, () => deposit(base.send, proxy, state.vault, '0.003')],
    [base, null, () => base.send.writeContract({ address: state.token, abi: erc20Abi, functionName: 'transfer', args: [state.vault, supply] })],
    [reactive, null, () => reactive.send.writeContract({ address: state.scheduler, abi: parseAbi(['function configureVault(address)']),
      functionName: 'configureVault', args: [state.vault], type: 'legacy' })],
  ]
  while (state.step < queue.length) {
    const [client, contract, submit] = queue[state.step]
    if (!state.pending) {
      state.pending = await submit()
      write(journal, JSON.stringify(state))
    }
    console.log('Confirming step', state.step + 1, state.pending)
    const receipt = await client.read.waitForTransactionReceipt({ hash: state.pending, timeout: 60_000 })
    if (receipt.status !== 'success') {
      delete state.pending
      write(journal, JSON.stringify(state))
      throw new Error('The transaction reverted. Check the receipt before restarting.')
    }
    if (contract) {
      if (!receipt.contractAddress) throw new Error('Missing deployment address.')
      state[contract] = receipt.contractAddress
    }
    ++state.step
    delete state.pending
    write(journal, JSON.stringify(state))
  }
  addEnv({ CATCHUP_REVIEW_VAULT: state.vault, CATCHUP_REVIEW_SCHEDULER: state.scheduler })
  console.log('Reviewer vault:', state.vault, 'Scheduler:', state.scheduler)
  console.log('Restart the web server. Read CATCHUP_REVIEW_CODE locally from .env.local.')
}

main().catch(error => {
  console.error(error.shortMessage ?? error.message)
  process.exitCode = 1
})
