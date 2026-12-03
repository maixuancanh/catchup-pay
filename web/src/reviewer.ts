import { getAddress, numberToHex, type Address, type Hash } from 'viem'
import type { InjectedProvider } from './chain'

export type Reviewer = { account: Address; vault: Address; scheduler: Address; provider: InjectedProvider }

export async function connectReviewer(code: string): Promise<Reviewer> {
  async function api(body: object) {
    const response = await fetch('/api/review', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CatchUp-Review-Code': code },
      body: JSON.stringify(body),
    })
    const data = await response.json()
    if (!response.ok) throw new Error(data.error)
    return data
  }
  const session = await api({ action: 'connect' })
  const account = getAddress(session.account)
  let chainId = 84532
  const provider = {
    async request({ method, params }: { method: string; params?: readonly unknown[] }) {
      if (method === 'eth_chainId') return numberToHex(chainId)
      if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [account]
      if (method === 'wallet_switchEthereumChain') {
        const selected = Number((params?.[0] as { chainId: string }).chainId)
        if (selected !== 84532 && selected !== 5318007) throw new Error('Select a CatchUp Pay testnet.')
        chainId = selected
        return null
      }
      if (method === 'eth_sendTransaction') {
        const tx = params?.[0] as { from: Address; to: Address; data: Hash; value?: string; chainId?: string }
        const { hash } = await api({ ...tx, action: 'send', chainId: tx.chainId ? Number(tx.chainId) : chainId })
        return hash
      }
      throw new Error('Unsupported reviewer wallet operation.')
    },
  } as InjectedProvider
  return { account, vault: getAddress(session.vault), scheduler: getAddress(session.scheduler), provider }
}
