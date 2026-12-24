// Dev-only demo of Usage limits across several computers (`?usageDemo`), with synthetic accounts that belong to no
// one (example.com). Build server has no bots.
//
// - One Claude account (Max, an organization, a long email) is read on four computers, each at another time. The
//   newest reading has no model pool, which an older one tells; Older laptop's names no account. The pool has less left
//   than the account's week.
// - Two ChatGPT accounts, one with its week used up, the other also read on Older laptop without its name: they stay
//   two accounts.
// - Antigravity has two model pools, and its reading is a few hours old.
// - xAI names no account, and has a week and a month.
import type { Computer } from '../../connection/types'
import { parseDeviceUsage, type DeviceUsage, type UsageLimitsApi } from '../../connection/usageLimits'

const minutesAgo = (now: number, minutes: number) => new Date(now - minutes * 60_000).toISOString()
const hoursFromNow = (now: number, hours: number) => new Date(now + hours * 3_600_000).toISOString()

/** The computers the demo adds to the account, all with this phone. */
export function usageDemoComputers(now: number): Computer[] {
  return [
    { nodeId: 'node-home', name: 'Home desktop', kind: 'computer', online: true, enrolled: true, lastSeenAt: now },
    { nodeId: 'node-build', name: 'Build server', kind: 'computer', online: true, enrolled: true, lastSeenAt: now },
    { nodeId: 'node-older', name: 'Older laptop', kind: 'computer', online: true, enrolled: true, lastSeenAt: now },
  ]
}

/** Computers in the demo with no bots. */
export const USAGE_DEMO_BOTLESS: ReadonlySet<string> = new Set(['node-build'])

/** A synthetic account key, as a computer derives one (`a1.` and a digest). */
const key = (seed: string) => `a1.${seed.padEnd(32, 'x').slice(0, 32)}`
const CLAUDE = { key: key('demoClaudeSamRivera'), email: 'sam.rivera.longer-name@example-research-labs.com', organization: 'Example Research Labs', plan: 'Max' }

/** What each demo computer answers to `usage.limits`; undefined for one that does not offer it. */
export function demoUsageAnswer(nodeId: string, now: number): unknown {
  const claude = (minutes: number, fiveHour: number, pool = true) => ({
    id: 'claude-subscription', provider: 'claude-subscription', label: 'Claude subscription', state: 'shown', readAt: minutesAgo(now, minutes),
    accounts: [{
      ...CLAUDE,
      limits: [
        { id: 'five_hour', label: '5-hour', left: fiveHour, resetsAt: hoursFromNow(now, 3.3) },
        { id: 'seven_day', label: 'Weekly', left: 41, resetsAt: hoursFromNow(now, 52) },
        ...(pool ? [{ id: 'seven_day_fable', label: 'Weekly · Fable', left: 12, resetsAt: hoursFromNow(now, 52) }] : []),
      ],
    }],
  })
  const chatgpt = (email: string, seed: string, plan: string, [fiveHour, weekly]: [number, number], [soon, later]: [number, number]) => ({
    id: 'codex', provider: 'openai-codex', label: 'Codex', state: 'shown', readAt: minutesAgo(now, 3),
    accounts: [{
      key: key(seed), email, plan,
      limits: [
        { id: 'five_hour', label: '5-hour', left: fiveHour, resetsAt: hoursFromNow(now, soon) },
        { id: 'seven_day', label: 'Weekly', left: weekly, resetsAt: hoursFromNow(now, later) },
      ],
    }],
  })
  const dev = chatgpt('dev@example.com', 'demoChatgptDev', 'Pro', [18, 64], [1.5, 80])
  /** What a computer that does not know the account tells: the same numbers, with no name. */
  const unnamed = <T extends { accounts: Array<{ limits: unknown }> }>(provider: T) => ({ ...provider, accounts: provider.accounts.map(({ limits }) => ({ limits })) })
  const answer = (providers: unknown[]) => ({ version: 1, now: new Date(now).toISOString(), providers })
  switch (nodeId) {
    case 'node-studio':
      return answer([claude(4, 72), dev])
    case 'node-home':
      return answer([claude(25, 80), chatgpt('alex@example.com', 'demoChatgptAlex', 'Plus', [100, 0], [5, 17])])
    case 'node-build':
      return answer([
        // The newest reading of the Claude account, without the model pool Studio Mac's tells.
        claude(1, 70, false),
        {
          id: 'antigravity', provider: 'antigravity', label: 'Antigravity', state: 'shown', readAt: minutesAgo(now, 190),
          accounts: [{
            key: key('demoAntigravityJo'), email: 'jo.park@example.com',
            limits: [
              { id: 'gemini-models:5h', label: 'Gemini Models · 5-hour limit', left: 89, resetsAt: hoursFromNow(now, 1.2) },
              { id: 'gemini-models:weekly', label: 'Gemini Models · Weekly limit', left: 7, resetsAt: hoursFromNow(now, 74) },
              { id: 'claude-and-gpt-models:5h', label: 'Claude and GPT models · 5-hour limit', left: 100, resetsAt: hoursFromNow(now, 5) },
              { id: 'claude-and-gpt-models:weekly', label: 'Claude and GPT models · Weekly limit', left: 50, resetsAt: hoursFromNow(now, 50) },
            ],
          }],
        },
        {
          id: 'xai', provider: 'xai', label: 'xAI', state: 'shown', readAt: minutesAgo(now, 2),
          accounts: [{
            limits: [
              { id: 'weekly', label: 'Weekly', left: 62, resetsAt: hoursFromNow(now, 90) },
              { id: 'monthly', label: 'Monthly', left: 74, resetsAt: hoursFromNow(now, 400) },
            ],
          }],
        },
        { id: 'openai', provider: 'openai', label: 'OpenAI', state: 'no_info', accounts: [] },
      ])
    case 'node-older':
      return answer([unnamed(claude(12, 75)), unnamed(dev)])
    default:
      return undefined
  }
}

/** A demo computer's `usage.limits`. */
export class FakeUsageLimits implements UsageLimitsApi {
  constructor(private readonly nodeId: string, private readonly latencyMs = 0, private readonly now = Date.now) {}

  async read(): Promise<DeviceUsage | undefined> {
    if (this.latencyMs) await new Promise((resolve) => setTimeout(resolve, this.latencyMs))
    const answer = demoUsageAnswer(this.nodeId, this.now())
    return answer === undefined ? undefined : parseDeviceUsage(answer, this.now())
  }
}
