import { timingSafeEqual } from 'node:crypto'
import { createPublicClient, createWalletClient, decodeFunctionData, defineChain, getAddress, http, parseAbi, parseEther, zeroAddress } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { baseSepolia } from 'viem/chains'

export const lasna = defineChain({ id: 5318007, name: 'Reactive Lasna', nativeCurrency: { name: 'Lasna REACT', symbol: 'lREACT', decimals: 18 },
  rpcUrls: { default: { http: ['https://lasna-rpc.rnk.dev/'] } } })
export const system = '0x8888888888888888888888888888888888888888'
export const proxy = '0x476f44b11f5c942c58f4c8e3d0300e5710743585'
const permissions = parseAbi([
  'function owner() view returns (address)',
  'function vault() view returns (address)',
  'function _CALLBACK_SENDER() view returns (address)',
  'function _SERVICE_PROVIDER() view returns (address)',
  'function setPlan(uint8,address,uint128,uint64,uint64,uint64,uint64,uint128)',
  'function cancelPlan(uint8)',
  'function pause()',
  'function resume() payable',
  'function debt(address) view returns (uint256)',
  'function depositTo(address) payable',
])

function reviewerMiddleware(env) {
  const { CATCHUP_REVIEW_CODE: code, CATCHUP_REVIEW_KEY: key, CATCHUP_REVIEW_VAULT: vaultInput,
    CATCHUP_REVIEW_SCHEDULER: schedulerInput } = env
  if (!code || !key || !vaultInput || !schedulerInput) return (_, response) => reply(response, 503, { error: 'The live reviewer vault is awaiting setup.' })
  if (code.length < 20 || !/^0x[\da-fA-F]{64}$/.test(key)) throw new Error('Invalid live reviewer credentials.')
  const account = privateKeyToAccount(key)
  const vault = getAddress(vaultInput)
  const scheduler = getAddress(schedulerInput)
  const clients = new Map([baseSepolia, lasna].map(chain => {
    const rpc = chain.id === lasna.id ? 'https://lasna-rpc.rnk.dev/' : 'https://base-sepolia-rpc.publicnode.com'
    return [chain.id, { reader: createPublicClient({ chain, transport: http(rpc) }),
      signer: createWalletClient({ account, chain, transport: http(rpc) }) }]
  }))
  const base = clients.get(baseSepolia.id).reader
  const reactive = clients.get(lasna.id).reader
  const secret = Buffer.from(code)
  let ready
  let pending = false
  let attempts = 0
  const deposits = new Set()
  const resumeBudget = parseEther('0.01')

  async function verify() {
    const read = (client, address, functionName) => client.readContract({ address, abi: permissions, functionName })
    const [baseChain, reactiveChain, vaultOwner, schedulerOwner, callbackSender, linkedVault, serviceProvider] = await Promise.all([
      base.getChainId(), reactive.getChainId(), read(base, vault, 'owner'), read(reactive, scheduler, 'owner'),
      read(base, vault, '_CALLBACK_SENDER'), read(reactive, scheduler, 'vault'), read(base, vault, '_SERVICE_PROVIDER'),
    ])
    if (baseChain !== baseSepolia.id || reactiveChain !== lasna.id || vaultOwner !== account.address || schedulerOwner !== account.address
        || callbackSender !== scheduler || linkedVault !== vault || serviceProvider.toLowerCase() !== proxy) {
      throw new Error('The dedicated reviewer deployment is not linked or its testnet owner differs from the signer.')
    }
  }

  return async (request, response) => {
    if (request.method !== 'POST') return reply(response, 405, { error: 'Use POST.' })
    const candidate = Buffer.from(request.headers['x-catchup-review-code'] ?? '')
    if (candidate.length !== secret.length || !timingSafeEqual(candidate, secret)) return reply(response, 403, { error: 'Invalid live review access code.' })
    try {
      ready ??= verify().catch(error => { ready = undefined; throw error })
      await ready
      const body = await readJson(request)
      if (body.action === 'connect') return reply(response, 200, { account: account.address, vault, scheduler })
      if (body.action !== 'send') return reply(response, 400, { error: 'Unknown reviewer action.' })
      if (pending) return reply(response, 409, { error: 'A reviewer transaction is being sent. Try again shortly.' })
      if (attempts >= 40) return reply(response, 429, { error: 'This review session has reached its transaction limit.' })
      pending = true
      try {
        const id = body.chainId
        const entry = clients.get(id)
        if (!entry || typeof body.data !== 'string' || !/^0x(?:[0-9a-fA-F]{2}){4,260}$/.test(body.data)) throw new Error('Invalid reviewer transaction.')
        const target = getAddress(body.to).toLowerCase()
        const value = BigInt(body.value ?? 0)
        const { functionName, args } = decodeFunctionData({ abi: permissions, data: body.data })
        if (value < 0n) throw new Error('Invalid transaction value.')
        const baseAction = id === baseSepolia.id && target === vault.toLowerCase() && value === 0n
          && ['setPlan', 'cancelPlan'].includes(functionName)
        const lasnaAction = id === lasna.id && target === scheduler.toLowerCase()
          && ((functionName === 'pause' && value === 0n) || (functionName === 'resume' && value <= resumeBudget))
        const expectedFunding = id === lasna.id ? parseEther('1.5') : parseEther('0.003')
        const funding = functionName === 'depositTo' && target === (id === lasna.id ? system : proxy)
          && args[0] === (id === lasna.id ? scheduler : vault) && value === expectedFunding && !deposits.has(id)
        if (!baseAction && !lasnaAction && !funding) throw new Error('This transaction is outside the reviewer vault permissions.')
        if (functionName === 'setPlan' && (args[0] > 1 || args[1] === zeroAddress || args[2] > parseEther('30') || args[7] > parseEther('30'))) {
          throw new Error('Reviewer schedules support up to 30 test tokens per payment and per catch-up budget.')
        }
        if (functionName === 'resume') {
          const debt = await reactive.readContract({ address: system, abi: permissions, functionName: 'debt', args: [scheduler] })
          if (value !== debt) throw new Error('Lasna debt changed. Refresh before resuming.')
        }
        const estimate = await entry.reader.estimateGas({ account: account.address, to: target, data: body.data, value })
        const gas = (estimate * 110n + 99n) / 100n
        if (gas > 500_000n) throw new Error('The reviewer transaction exceeds its gas budget.')
        const gasPrice = await entry.reader.getGasPrice()
        if (gasPrice * gas > (id === lasna.id ? parseEther('0.1') : parseEther('0.001'))) throw new Error('The network fee exceeds the reviewer budget.')
        ++attempts
        if (funding) deposits.add(id)
        const hash = await entry.signer.sendTransaction({ to: target, data: body.data, value, gas, gasPrice, type: 'legacy' })
        return reply(response, 200, { hash })
      } finally {
        pending = false
      }
    } catch (error) {
      return reply(response, 400, { error: (error.shortMessage ?? error.message ?? 'Live transaction failed.').slice(0, 220) })
    }
  }
}

async function readJson(request) {
  let body = ''
  for await (const chunk of request) {
    body += chunk
    if (body.length > 1500) throw new Error('Reviewer request is too large.')
  }
  return JSON.parse(body)
}

function reply(response, status, value) {
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
  response.end(JSON.stringify(value))
}

export function reviewerPlugin(env) {
  const mount = server => { server.middlewares.use('/api/review', reviewerMiddleware(env)) }
  return { name: 'catchup-live-review', configureServer: mount, configurePreviewServer: mount }
}
