// Account computers that answer in memory, for the demo build and tests (src/connection/accountComputers.ts):
//   ?plus&plusLinked&accountComputers         two computers on the account; a connect waits for Allow
//   &accountAllowMs=4000                      the computer allows this phone that long after the connect
//   &accountDecline                           the computer declines instead
//   &accountOffline                           the computer can't be reached
//   &accountNone                              the account has no computers yet
import type { AccountDevice, EngineComputerReason, EngineComputerStatus, EngineComputerStatusKind } from '../../net/engine/contract'
import type { AccountComputersApi } from '../../connection/accountComputers'

export interface FakeAccountsOptions {
  devices?: AccountDevice[]
  /** The computer answers this long after a connect (default: never, it keeps waiting for Allow). */
  answerAfterMs?: number
  /** How it answers: Allow (default) or Decline. */
  answer?: 'allow' | 'decline'
  /** The computer can't be reached. */
  offline?: boolean
  shortId?: string
  /** The names computers said when they last connected here, by identity. */
  names?: Record<string, string>
}

export interface FakeAccounts extends AccountComputersApi {
  /** The computer's owner answers now, as the engine would tell it. */
  answer(identity: string, answer: 'allow' | 'decline'): void
  readonly calls: string[]
}

export const DEMO_ACCOUNT_DEVICES: AccountDevice[] = [
  { identity: '04a1b2c3d4e5f60718293a4b5c6d7e8f90', endpoint: 'e1', kind: 'computer', platform: 'macOS arm64' },
  { identity: '04f0e1d2c3b4a59687786950413a2b1c0d', endpoint: 'e2', kind: 'computer', platform: 'Linux x86_64' },
]

export function createFakeAccounts(options: FakeAccountsOptions = {}): FakeAccounts {
  const devices = options.devices ?? DEMO_ACCOUNT_DEVICES
  const statuses = new Map<string, EngineComputerStatus>()
  const kept = new Map<string, string>()
  const listeners = new Set<() => void>()
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  const calls: string[] = []
  const emit = () => { for (const listener of [...listeners]) listener() }
  const set = (identity: string, kind: EngineComputerStatusKind, reason?: EngineComputerReason) => {
    const name = kept.get(identity)
    if (name === undefined) return
    statuses.set(identity, { identity, name, kind, ...(reason ? { reason } : {}) })
    emit()
  }
  const fake: FakeAccounts = {
    calls,
    async devices() {
      return devices.map((d) => ({ ...d }))
    },
    async refresh() {
      calls.push('refresh')
    },
    async shortId() {
      return options.shortId ?? '3f9a0c7e12b45d68'
    },
    name: (identity) => options.names?.[identity],
    async connect(identity, name) {
      calls.push(`connect ${identity}`)
      kept.set(identity, name)
      clearTimeout(timers.get(identity))
      set(identity, 'connecting')
      timers.set(identity, setTimeout(() => {
        if (options.offline) return set(identity, 'offline')
        set(identity, 'offline', 'awaiting_approval')
        if (options.answerAfterMs !== undefined) {
          timers.set(identity, setTimeout(() => fake.answer(identity, options.answer ?? 'allow'), options.answerAfterMs))
        }
      }, 300))
    },
    async disconnect(identity) {
      calls.push(`disconnect ${identity}`)
      clearTimeout(timers.get(identity))
      kept.delete(identity)
      statuses.delete(identity)
      emit()
    },
    status: (identity) => statuses.get(identity),
    has: (identity) => kept.has(identity),
    onChange(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    answer(identity, answer) {
      clearTimeout(timers.get(identity))
      if (answer === 'allow') set(identity, 'connected')
      else set(identity, 'offline', 'access_denied')
    },
  }
  return fake
}

/** The demo's account computers from the page's query, or undefined without `accountComputers`. */
export function fakeAccountsFromQuery(search: string): FakeAccounts | undefined {
  const query = new URLSearchParams(search)
  if (!query.has('accountComputers')) return undefined
  const allowMs = Number(query.get('accountAllowMs'))
  return createFakeAccounts({
    ...(query.has('accountNone') ? { devices: [] } : {}),
    ...(Number.isFinite(allowMs) && query.has('accountAllowMs') ? { answerAfterMs: allowMs } : {}),
    ...(query.has('accountDecline') ? { answer: 'decline' as const, answerAfterMs: Number.isFinite(allowMs) && query.has('accountAllowMs') ? allowMs : 2000 } : {}),
    ...(query.has('accountOffline') ? { offline: true } : {}),
  })
}
