import { ArrowUpRight, FileText, House } from 'lucide-react'
import type { ReactNode } from 'react'
import { BaseError } from 'viem'
import { planNames, type PlanId } from './chain'

export function message(error: unknown) {
  return error instanceof BaseError ? error.shortMessage : error instanceof Error ? error.message : 'The request failed.'
}

export function Pill({ children, tone = 'neutral' }: { children: ReactNode; tone?: 'green' | 'neutral' | 'warm' }) {
  return <span className={'pill ' + tone}>{children}</span>
}

export function ExplorerLink({ url, children, label }: { url: string; children: ReactNode; label?: string }) {
  return <a href={url} target="_blank" rel="noreferrer" aria-label={label} className="explorer">{children}<ArrowUpRight size={14} /></a>
}

export function Stat({ title, amount, unit, detail }: { title: string; amount: string | number; unit: string; detail: string }) {
  return <div className="stat"><span>{title}</span><strong>{amount}<small>{unit}</small></strong><p>{detail}</p></div>
}

export function PlanCard({ id, active, amount, unit, recipient, policy, deadline, remaining, children }: {
  id: PlanId; active: boolean; amount: string; unit: string; recipient: ReactNode; policy: string;
  deadline: string; remaining: string; children?: ReactNode
}) {
  const Icon = id === 0 ? House : FileText
  return <article className="plan card">
    <div className="plan-head">
      <div className={'icon-box ' + (id === 0 ? 'family' : 'service')}><Icon size={20} /></div>
      <div><h3>{planNames[id]}</h3><p>Priority {id + 1}</p></div>
      <Pill tone={active ? 'green' : 'neutral'}>{active ? 'Active' : 'Inactive'}</Pill>
    </div>
    <div className="plan-amount">{amount} <small>{unit} per period</small></div>
    <dl className="plan-details">
      <div><dt>Recipient</dt><dd>{recipient}</dd></div>
      <div><dt>Late payments</dt><dd>{policy}</dd></div>
      <div><dt>Payment deadline</dt><dd>{deadline}</dd></div>
      <div><dt>Catch-up budget left</dt><dd>{remaining}</dd></div>
    </dl>
    {children}
  </article>
}

export function SectionTitle({ icon, title, description, trailing }: { icon: ReactNode; title: string; description?: string; trailing?: ReactNode }) {
  return <div className="section-title">
    <span className="section-icon">{icon}</span>
    <div><h2>{title}</h2>{description && <p>{description}</p>}</div>
    {trailing && <div className="section-trailing">{trailing}</div>}
  </div>
}

