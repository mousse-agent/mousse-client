// Dev-only demo of the Usage tab across several computers (`?usageDemo`), with synthetic accounts that belong to no
// one (example.com). Studio Mac, Home desktop and Build server answer `usage.limits`; Build server has no bots; Older
// laptop runs a Mousse from before `usage.limits`, so the tab reads it through its bots.
//
// - One Claude account (Max, an organization, a long email) is read on three computers, each at another time; the
//   newest reading has no model pool, which an older one tells.
// - Two ChatGPT accounts read exactly the same numbers and resets, on two computers: they stay two accounts.
// - Antigravity names no account, and its reading is a few hours old.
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
        ...(pool ? [{ id: 'seven_day_fable', label: 'Weekly · Fable (research preview models)', left: 88, resetsAt: hoursFromNow(now, 52) }] : []),
      ],
    }],
  })
  const chatgpt = (email: string, seed: string, plan: string) => ({
    id: 'codex', provider: 'openai-codex', label: 'Codex', state: 'shown', readAt: minutesAgo(now, 3),
    accounts: [{
      key: key(seed), email, plan,
      limits: [
        { id: 'five_hour', label: '5-hour', left: 18, resetsAt: hoursFromNow(now, 1.5) },
        { id: 'seven_day', label: 'Weekly', left: 64, resetsAt: hoursFromNow(now, 80) },
      ],
    }],
  })
  const answer = (providers: unknown[]) => ({ version: 1, now: new Date(now).toISOString(), providers })
  switch (nodeId) {
    case 'node-studio':
      return answer([claude(4, 72), chatgpt('dev@example.com', 'demoChatgptDev', 'Pro')])
    case 'node-home':
      return answer([claude(25, 80), chatgpt('alex@example.com', 'demoChatgptAlex', 'Plus')])
    case 'node-build':
      return answer([
        // The newest reading of the Claude account, without the model pool Studio Mac's tells.
        claude(1, 70, false),
        {
          id: 'antigravity', provider: 'antigravity', label: 'Antigravity', state: 'shown', readAt: minutesAgo(now, 190),
          accounts: [{ limits: [{ id: 'daily', label: 'Daily', left: 55, resetsAt: hoursFromNow(now, 9) }] }],
        },
        { id: 'openai', provider: 'openai', label: 'OpenAI', state: 'no_info', accounts: [] },
      ])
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
