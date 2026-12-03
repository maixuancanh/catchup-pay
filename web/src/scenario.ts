export const replay = [
  {
    label: 'Before interruption', title: 'Two schedules, one funded vault',
    description: 'The vault starts with 100 test tokens. Family allowance has a 30-token catch-up limit. The service bill must be paid on time.',
    balance: 100, family: 0, service: 0, remaining: 30, serviceActive: true,
  },
  {
    label: 'Callbacks paused', title: 'Two due dates pass',
    description: 'Callback delivery is paused for this scenario. The payer cancels the service bill on Base while delivery is offline.',
    balance: 100, family: 0, service: 0, remaining: 30, serviceActive: false,
  },
  {
    label: 'Scheduler resumes', title: 'Only the latest eligible payment goes through',
    description: 'After resuming, Reactive refreshes both plans and catches up the latest family payment. The earlier period is skipped and the service bill stays cancelled.',
    balance: 70, family: 30, service: 0, remaining: 0, serviceActive: false,
  },
  {
    label: 'Callback repeated', title: 'A repeat callback moves 0 tokens',
    description: 'The family payment was already settled. A stale service callback also moves no funds because the plan was cancelled on Base.',
    balance: 70, family: 30, service: 0, remaining: 0, serviceActive: false,
  },
] as const

export const scenarioHistory = [
  { step: 1, title: 'Service bill cancelled', slot: 'Service bill', reason: 'The payer cancelled on Base during the interruption.', amount: 0, tag: 'Cancelled', style: 'neutral' },
  { step: 2, title: 'Earlier family period skipped', slot: 'Family allowance · Period 1', reason: 'Only the latest due period was eligible for catch-up.', amount: 0, tag: 'Skipped', style: 'neutral' },
  { step: 2, title: 'Latest family period paid', slot: 'Family allowance · Period 2', reason: 'The period was inside the 48-hour window and within budget.', amount: 30, tag: 'Paid', style: 'green' },
  { step: 3, title: 'Repeat callback ignored', slot: 'Family allowance · Period 2', reason: 'The vault had already settled this period.', amount: 0, tag: 'Duplicate', style: 'neutral' },
  { step: 3, title: 'Stale service callback ignored', slot: 'Service bill', reason: 'The plan was cancelled before the stale callback arrived.', amount: 0, tag: 'Cancelled', style: 'neutral' },
] as const
