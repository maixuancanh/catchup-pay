import {
  createPublicClient, createWalletClient, custom, erc20Abi, formatUnits, getAddress, http,
  isAddress, parseAbi, parseAbiItem, zeroAddress, type Address, type EIP1193Provider,
} from 'viem'
import { baseSepolia } from 'viem/chains'
import deployment from '../../evidence/deployment.json'

const configuredAddress = (import.meta.env.VITE_BASE_SEPOLIA_VAULT ?? deployment.vault).trim()
export const vaultAddress = configuredAddress && isAddress(configuredAddress) && configuredAddress.toLowerCase() !== zeroAddress
  ? getAddress(configuredAddress) : undefined

export const baseClient = createPublicClient({
  chain: baseSepolia,
  transport: http(import.meta.env.VITE_BASE_SEPOLIA_RPC_URL || 'https://base-sepolia-rpc.publicnode.com'),
})

export const lasnaClient = createPublicClient({
  transport: http(import.meta.env.VITE_LASNA_RPC_URL || 'https://lasna-rpc.rnk.dev/'),
})

export const vaultAbi = parseAbi([
  'struct Plan { uint64 version; address recipient; uint128 amount; uint64 start; uint64 period; uint64 grace; uint64 catchUpWindow; uint128 catchUpRemaining; bool active; uint64 nextSlot; bool lastSettledPaid; }',
  'function getPlan(uint8 id) view returns (Plan)',
  'function preview(uint8 id) view returns (uint64 slot, uint256 due, uint8 state)',
  'function token() view returns (address)',
  'function owner() view returns (address)',
  'function cancelPlan(uint8 id)',
  'function setPlan(uint8 id, address recipient, uint128 amount, uint64 start, uint64 period, uint64 grace, uint64 catchUpWindow, uint128 catchUpBudget)',
])

export const planIds = [0, 1] as const
export type PlanId = typeof planIds[number]
export const planNames = ['Family allowance', 'Service bill'] as const

export type InjectedProvider = EIP1193Provider & {
  on?: (event: 'accountsChanged', listener: (accounts: string[]) => void) => void
  removeListener?: (event: 'accountsChanged', listener: (accounts: string[]) => void) => void
}

export function injectedProvider() {
  return (window as Window & { ethereum?: InjectedProvider }).ethereum
}

export function walletClient(provider: InjectedProvider) {
  return createWalletClient({ chain: baseSepolia, transport: custom(provider) })
}

export function baseExplorer(kind: 'tx' | 'address', value: string) {
  return baseSepolia.blockExplorers.default.url + '/' + kind + '/' + value
}

export async function readVault(address: Address) {
  const [chainId, block] = await Promise.all([baseClient.getChainId(), baseClient.getBlock()])
  if (chainId !== baseSepolia.id) throw new Error('The RPC endpoint did not return Base Sepolia.')
  const blockNumber = block.number
  if (blockNumber === null) throw new Error('The RPC endpoint did not return a confirmed block.')
  const contract = { address, abi: vaultAbi, blockNumber } as const
  const [token, owner, plans] = await Promise.all([
    baseClient.readContract({ ...contract, functionName: 'token' }),
    baseClient.readContract({ ...contract, functionName: 'owner' }),
    Promise.all(planIds.map(async id => {
      const [plan, preview] = await Promise.all([
        baseClient.readContract({ ...contract, functionName: 'getPlan', args: [id] }),
        baseClient.readContract({ ...contract, functionName: 'preview', args: [id] }),
      ])
      return { id, ...plan, preview }
    })),
  ])
  const tokenContract = { address: token, abi: erc20Abi, blockNumber } as const
  const [symbol, decimals, balance, recipientBalances] = await Promise.all([
    baseClient.readContract({ ...tokenContract, functionName: 'symbol' }),
    baseClient.readContract({ ...tokenContract, functionName: 'decimals' }),
    baseClient.readContract({ ...tokenContract, functionName: 'balanceOf', args: [address] }),
    Promise.all(plans.map(plan => plan.version > 0n
      ? baseClient.readContract({ ...tokenContract, functionName: 'balanceOf', args: [plan.recipient] })
      : Promise.resolve(null))),
  ])
  return { address, owner, token, symbol, decimals, balance, plans, recipientBalances, blockNumber, timestamp: block.timestamp }
}

export type VaultSnapshot = Awaited<ReturnType<typeof readVault>>

const slotPaid = parseAbiItem('event SlotPaid(uint8 indexed planId, uint64 indexed version, uint64 indexed slot, address recipient, uint128 amount, bool caughtUp, uint128 catchUpRemaining)')
const slotsSkipped = parseAbiItem('event SlotsSkipped(uint8 indexed planId, uint64 indexed version, uint64 firstSlot, uint64 lastSlot, uint8 reason)')

export async function readRecentSkips(address: Address, blockNumber: bigint, lookback: bigint) {
  const logs = await baseClient.getLogs({
    address, event: slotsSkipped, strict: true,
    fromBlock: blockNumber > lookback ? blockNumber - lookback : 0n, toBlock: blockNumber,
  })
  return logs.reverse().slice(0, 10)
}

export async function readRecentPayments(address: Address, blockNumber: bigint, lookback = 2_000n) {
  const logs = await baseClient.getLogs({
    address, event: slotPaid, strict: true, fromBlock: blockNumber > lookback ? blockNumber - lookback : 0n, toBlock: blockNumber,
  })
  return logs.reverse().slice(0, 10)
}

export async function cancelPlan(provider: InjectedProvider, address: Address, id: PlanId, account: Address, expectedVersion: bigint, onBroadcast: (hash: `0x${string}`) => void) {
  const wallet = walletClient(provider)
  if (await wallet.getChainId() !== baseSepolia.id) await wallet.switchChain({ id: baseSepolia.id })
  const plan = await baseClient.readContract({
    address, abi: vaultAbi, functionName: 'getPlan', args: [id],
  })
  if (!plan.active || plan.version !== expectedVersion) {
    throw new Error('This schedule changed. Refresh the vault before cancelling.')
  }
  const { request } = await baseClient.simulateContract({
    address, abi: vaultAbi, functionName: 'cancelPlan', args: [id], account,
  })
  const hash = await wallet.writeContract(request)
  onBroadcast(hash)
  const receipt = await baseClient.waitForTransactionReceipt({ hash, timeout: 120_000 })
  if (receipt.status !== 'success') throw new Error('Base Sepolia reverted the cancellation.')
  return receipt.transactionHash
}

export function tokenAmount(value: bigint, decimals: number) {
  return formatUnits(value, decimals)
}

export function shortAddress(address: string) {
  return address.slice(0, 6) + '…' + address.slice(-4)
}
