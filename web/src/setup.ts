import { BaseError, createWalletClient, custom, defineChain, encodeDeployData, erc20Abi, formatEther, parseAbi, parseEther, type Address, type Hash, type Hex } from 'viem'
import { baseSepolia } from 'viem/chains'
import { baseClient, lasnaClient, type InjectedProvider } from './chain'

const system = '0x8888888888888888888888888888888888888888'
const proxy = '0x476F44b11F5C942c58f4c8E3d0300E5710743585'
const lasna = defineChain({
  id: 5318007, name: 'Reactive Lasna', nativeCurrency: { name: 'Lasna REACT', symbol: 'lREACT', decimals: 18 },
  rpcUrls: { default: { http: ['https://lasna-rpc.rnk.dev'] } },
})
const fees = parseAbi([
  'function depositTo(address recipient) payable',
  'function reserves(address) view returns (uint256)',
  'function debt(address) view returns (uint256)',
])
const schedulerAbi = parseAbi([
  'constructor(address owner)', 'function configureVault(address vault)', 'function vault() view returns (address)', 'function paused() view returns (bool)',
  'function owner() view returns (address)', 'function pause()', 'function resume() payable', 'function idleCron() view returns (bool)',
])
const tokenAbi = parseAbi(['constructor(address recipient, uint256 supply)'])
const vaultConstructor = parseAbi(['constructor(address token, address payer, address proxy, address scheduler) payable'])
const supply = parseEther('100')
const schedulerFunding = parseEther('1.5')

export const setupSteps = [
  'Deploy scheduler on Lasna',
  'Deposit 1.5 lREACT in scheduler reserve',
  'Deploy 100 test tokens on Base Sepolia',
  'Deploy personal vault on Base Sepolia',
  'Deposit 0.003 Base Sepolia ETH in callback reserve',
  'Transfer 100 test tokens into the vault',
  'Link the vault on Lasna and start monitoring',
]

export type Setup = { step: number; scheduler?: Address; token?: Address; vault?: Address; pending?: Hash }
const onLasna = (step: number) => step === 0 || step === 1 || step === 6

async function walletOn(provider: InjectedProvider, chain: typeof lasna | typeof baseSepolia) {
  const wallet = createWalletClient({ chain, transport: custom(provider) })
  if (await wallet.getChainId() !== chain.id) {
    try {
      await wallet.switchChain({ id: chain.id })
    } catch (error) {
      if ((error as { code?: number }).code !== 4902) throw error
      await wallet.addChain({ chain })
      await wallet.switchChain({ id: chain.id })
    }
  }
  return wallet
}

export async function submitSetup(provider: InjectedProvider, account: Address, state: Setup) {
  const wallet = await walletOn(provider, onLasna(state.step) ? lasna : baseSepolia)
  switch (state.step) {
    case 0: {
      const bytecode = (await import('./creation-bytecode.json')).default.CatchUpReactive as Hex
      const data = encodeDeployData({ abi: schedulerAbi, bytecode, args: [account] })
      const [estimate, gasPrice, balance] = await Promise.all([
        lasnaClient.estimateGas({ account, data }),
        lasnaClient.getGasPrice(),
        lasnaClient.getBalance({ address: account }),
      ])
      const gas = (estimate * 110n + 99n) / 100n
      if (balance < gas * gasPrice) {
        throw new Error('This wallet needs ' + formatEther(gas * gasPrice) + ' lREACT for the scheduler deployment gas limit.')
      }
      try {
        // Supply the network's gas estimate and price to the wallet for this contract creation.
        return await wallet.deployContract({ account, abi: schedulerAbi, bytecode, args: [account], gas, gasPrice, type: 'legacy' })
      } catch (error) {
        const reason = error instanceof BaseError ? error.shortMessage : error instanceof Error ? error.message : ''
        if (!/internal error/i.test(reason)) throw error
        const detail = error instanceof BaseError && error.details !== reason ? error.details?.split('\n')[0].slice(0, 180) : undefined
        throw new Error('The wallet returned an internal error after Lasna estimated the deployment gas. Check the wallet activity for a submitted transaction before retrying.' + (detail ? ' Wallet detail: ' + detail : ''))
      }
    }
    case 1:
      return wallet.writeContract({ account, address: system, abi: fees, functionName: 'depositTo', args: [state.scheduler!], value: schedulerFunding })
    case 2:
      return wallet.deployContract({ account, abi: tokenAbi, bytecode: (await import('./creation-bytecode.json')).default.DemoToken as Hex, args: [account, supply] })
    case 3:
      return wallet.deployContract({ account, abi: vaultConstructor, bytecode: (await import('./creation-bytecode.json')).default.CatchUpVault as Hex, args: [state.token!, account, proxy, state.scheduler!] })
    case 4:
      return wallet.writeContract({ account, address: proxy, abi: fees, functionName: 'depositTo', args: [state.vault!], value: parseEther('0.003') })
    case 5:
      return wallet.writeContract({ account, address: state.token!, abi: erc20Abi, functionName: 'transfer', args: [state.vault!, supply] })
    case 6:
      return wallet.writeContract({ account, address: state.scheduler!, abi: schedulerAbi, functionName: 'configureVault', args: [state.vault!] })
    default:
      throw new Error('The personal vault setup is already complete.')
  }
}

export type MaintenanceAction = 'pause' | 'resume' | 'fundLasna' | 'fundBase'

export async function maintainScheduler(provider: InjectedProvider, account: Address, scheduler: Address, vault: Address, action: MaintenanceAction) {
  const wallet = await walletOn(provider, action === 'fundBase' ? baseSepolia : lasna)
  const owner = await lasnaClient.readContract({ address: scheduler, abi: schedulerAbi, functionName: 'owner' })
  if (owner.toLowerCase() !== account.toLowerCase()) throw new Error('Connect the scheduler owner to continue.')
  if (action === 'fundBase' || action === 'fundLasna') {
    const isBase = action === 'fundBase'
    return wallet.writeContract({ account, address: isBase ? proxy : system, abi: fees, functionName: 'depositTo',
      args: [isBase ? vault : scheduler], value: parseEther(isBase ? '0.003' : '1.5') })
  }
  if (action === 'pause') return wallet.writeContract({ account, address: scheduler, abi: schedulerAbi, functionName: 'pause' })
  const value = await lasnaClient.readContract({ address: system, abi: fees, functionName: 'debt', args: [scheduler] })
  return wallet.writeContract({ account, address: scheduler, abi: schedulerAbi, functionName: 'resume', value })
}

export async function confirmMaintenance(hash: Hash, action: MaintenanceAction) {
  const client = action === 'fundBase' ? baseClient : lasnaClient
  return client.waitForTransactionReceipt({ hash, timeout: 45_000 })
}

export async function confirmSetup(state: Setup & { pending: Hash }): Promise<Setup> {
  const client = onLasna(state.step) ? lasnaClient : baseClient
  const receipt = await client.waitForTransactionReceipt({ hash: state.pending, timeout: 45_000 })
  if (receipt.status === 'reverted') return { ...state, pending: undefined }
  const next = { ...state, pending: undefined, step: state.step + 1 }
  const deployment = state.step === 0 ? 'scheduler' : state.step === 2 ? 'token' : state.step === 3 ? 'vault' : undefined
  if (deployment) {
    if (!receipt.contractAddress) throw new Error('The deployment receipt did not return an address.')
    next[deployment] = receipt.contractAddress
  }
  return next
}

export async function importSchedulerDeployment(hash: Hash, owner: Address): Promise<Setup> {
  const [chainId, transaction, receipt, artifacts] = await Promise.all([
    lasnaClient.getChainId(), lasnaClient.getTransaction({ hash }), lasnaClient.getTransactionReceipt({ hash }),
    import('./creation-bytecode.json'),
  ])
  const expected = encodeDeployData({ abi: schedulerAbi, bytecode: artifacts.default.CatchUpReactive as Hex, args: [owner] })
  if (chainId !== lasna.id || transaction.to !== null || transaction.input.toLowerCase() !== expected.toLowerCase()
      || receipt.status !== 'success' || !receipt.contractAddress) {
    throw new Error('Use a successful Lasna deployment of this scheduler for the connected wallet.')
  }
  const scheduler = receipt.contractAddress
  const [deployedOwner, linkedVault] = await Promise.all([
    lasnaClient.readContract({ address: scheduler, abi: schedulerAbi, functionName: 'owner' }),
    lasnaClient.readContract({ address: scheduler, abi: schedulerAbi, functionName: 'vault' }),
  ])
  if (deployedOwner.toLowerCase() !== owner.toLowerCase() || !/^0x0{40}$/.test(linkedVault)) {
    throw new Error('The scheduler must belong to the connected wallet and have no vault linked yet.')
  }
  return { step: 1, scheduler }
}

export async function verifySchedulerFunding(scheduler: Address) {
  const block = await lasnaClient.getBlockNumber()
  const ledger = { address: system, abi: fees, args: [scheduler], blockNumber: block } as const
  const [reserve, debt] = await Promise.all([
    lasnaClient.readContract({ ...ledger, functionName: 'reserves' }),
    lasnaClient.readContract({ ...ledger, functionName: 'debt' }),
  ])
  if (reserve < schedulerFunding || debt !== 0n) {
    throw new Error('Lasna shows ' + formatEther(reserve) + ' lREACT in reserve and ' + formatEther(debt)
      + ' lREACT in debt. Setup needs 1.5 lREACT in reserve and no debt.')
  }
}

export async function verifyVaultLink(scheduler: Address, vault: Address, owner: Address) {
  const contract = { address: scheduler, abi: schedulerAbi } as const
  const [linkedVault, schedulerOwner] = await Promise.all([
    lasnaClient.readContract({ ...contract, functionName: 'vault' }),
    lasnaClient.readContract({ ...contract, functionName: 'owner' }),
  ])
  if (linkedVault.toLowerCase() !== vault.toLowerCase() || schedulerOwner.toLowerCase() !== owner.toLowerCase()) {
    throw new Error('Lasna has not confirmed the link between this scheduler and vault for your wallet.')
  }
}

export async function readScheduler(address: Address, vault: Address) {
  const block = await lasnaClient.getBlock()
  const ledger = { address: system, abi: fees, args: [address], blockNumber: block.number } as const
  const baseLedger = { address: proxy, abi: fees, args: [vault] } as const
  const [reserve, debt, paused, idleCron, callbackReserve, callbackDebt] = await Promise.all([
    lasnaClient.readContract({ ...ledger, functionName: 'reserves' }),
    lasnaClient.readContract({ ...ledger, functionName: 'debt' }),
    lasnaClient.readContract({ address, abi: schedulerAbi, functionName: 'paused', blockNumber: block.number }),
    lasnaClient.readContract({ address, abi: schedulerAbi, functionName: 'idleCron', blockNumber: block.number }).catch(() => undefined),
    baseClient.readContract({ ...baseLedger, functionName: 'reserves' }),
    baseClient.readContract({ ...baseLedger, functionName: 'debt' }),
  ])
  return { reserve: formatEther(reserve), debt: formatEther(debt), callbackReserve: formatEther(callbackReserve), callbackDebt: formatEther(callbackDebt),
    needsFunding: reserve === 0n || debt > 0n || callbackReserve === 0n || callbackDebt > 0n, paused, idleCron, timestamp: block.timestamp }
}
