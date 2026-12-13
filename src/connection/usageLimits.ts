// A computer's provider limits, read from the computer itself (`usage.limits`, desktop
// src/mms/bridge/remote/deviceUsageLimits.ts) with the read grant: every provider its Usage page lists, whether or not
// it has bots, and the account each reading belongs to as the provider reports it. A computer from before the method
// tells nothing here; the Usage tab then reads it through its bots, as before.
import { NetError } from '../net/errors'

/** One limit: its window, the share left (0 to 100) and when it resets, on this phone's clock. */
export interface DeviceLimit {
  /** The window's stable id (`five_hour`, `seven_day`); absent from a bot's reading. */
  id?: string
  label: string
  left: number
  resetsAt?: number
}

export interface DeviceAccount {
  /** The same for the same provider account on every computer; absent when the provider names no account. */
  key?: string
  email?: string
  organization?: string
  plan?: string
  limits: DeviceLimit[]
  problem?: 'read_failed' | 'signed_out'
}

export type DeviceProviderState = 'shown' | 'reading' | 'no_info' | 'read_failed' | 'signed_out'

export interface DeviceProvider {
  /** The provider on that computer's Usage page. */
  id: string
  /** Its kind, for its logo and to scope its accounts. */
  provider: string
  label: string
  state: DeviceProviderState
  /** When the computer read it, on this phone's clock. */
  readAt?: number
  accounts: DeviceAccount[]
  budgetLeft?: number
}

export interface DeviceUsage {
  providers: DeviceProvider[]
}

export interface UsageLimitsApi {
  /** The computer's limits; undefined from a computer that does not offer them. Throws `UsageLimitsRefusedError`. */
  read(): Promise<DeviceUsage | undefined>
}

/** The computer does not let this phone read its limits (no read grant). */
export class UsageLimitsRefusedError extends Error {
  constructor() {
    super('This computer does not share its limits with this phone.')
    this.name = 'UsageLimitsRefusedError'
  }
}

export const USAGE_LIMITS_METHOD = 'usage.limits'
const REFUSALS: ReadonlySet<string> = new Set(['forbidden', 'revoked', 'disabled', 'not_enrolled', 'not_member'])
const MAX_PROVIDERS = 24
const MAX_ACCOUNTS = 12
const MAX_LIMITS = 8
/** A computer clock further off than this is not corrected for: its times are taken as they are. */
const MAX_SKEW_MS = 7 * 24 * 3_600_000
const STATES = new Set<DeviceProviderState>(['shown', 'reading', 'no_info', 'read_failed', 'signed_out'])
const KEY = /^a1\.[A-Za-z0-9_-]{16,64}$/
const EMAIL = /^[^\s@\x00-\x1f\x7f]+@[^\s@\x00-\x1f\x7f]+$/

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const text = (value: unknown, max: number): string | undefined => {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed && trimmed.length <= max && !/[\x00-\x1f\x7f]/.test(trimmed) ? trimmed : undefined
}
const share = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : undefined
const timeOf = (value: unknown): number | undefined => {
  const at = typeof value === 'string' && value.length <= 64 ? Date.parse(value) : NaN
  return Number.isFinite(at) ? at : undefined
}

/** An email as the phone shows it: one that looks like one, bounded; anything else is no email. */
export function emailOf(value: unknown): string | undefined {
  const email = text(value, 254)
  return email && EMAIL.test(email) ? email : undefined
}

function limitOf(value: unknown, shift: (at: number) => number): DeviceLimit | undefined {
  if (!isObject(value)) return undefined
  const label = text(value.label, 64)
  const left = share(value.left)
  if (!label || left === undefined) return undefined
  const id = text(value.id, 128)
  const resetsAt = timeOf(value.resetsAt)
  return { ...(id ? { id } : {}), label, left, ...(resetsAt !== undefined ? { resetsAt: shift(resetsAt) } : {}) }
}

function accountOf(value: unknown, shift: (at: number) => number): DeviceAccount | undefined {
  if (!isObject(value)) return undefined
  const key = typeof value.key === 'string' && KEY.test(value.key) ? value.key : undefined
  const email = emailOf(value.email)
  const organization = email ? text(value.organization, 128) : undefined
  const plan = text(value.plan, 48)
  const limits = (Array.isArray(value.limits) ? value.limits.slice(0, MAX_LIMITS) : []).flatMap((limit) => limitOf(limit, shift) ?? [])
  const problem = value.problem === 'read_failed' || value.problem === 'signed_out' ? value.problem : undefined
  return { ...(key ? { key } : {}), ...(email ? { email } : {}), ...(organization ? { organization } : {}), ...(plan ? { plan } : {}), limits, ...(problem ? { problem } : {}) }
}

/**
 * A `usage.limits` answer as the phone keeps it: each field checked and bounded, anything else dropped, and the
 * computer's times moved onto this phone's clock by how far the two clocks differ (`now` against `receivedAt`).
 * Undefined when it is not one.
 */
export function parseDeviceUsage(value: unknown, receivedAt = Date.now()): DeviceUsage | undefined {
  if (!isObject(value) || value.version !== 1 || !Array.isArray(value.providers)) return undefined
  const theirs = timeOf(value.now)
  const skew = theirs !== undefined && Math.abs(receivedAt - theirs) <= MAX_SKEW_MS ? receivedAt - theirs : 0
  const shift = (at: number) => at + skew
  const providers = value.providers.slice(0, MAX_PROVIDERS).flatMap((entry): DeviceProvider[] => {
    if (!isObject(entry)) return []
    const id = text(entry.id, 128)
    const provider = text(entry.provider, 128) ?? id
    if (!id || !provider || !STATES.has(entry.state as DeviceProviderState)) return []
    const readAt = timeOf(entry.readAt)
    const budgetLeft = share(entry.budgetLeft)
    const accounts = (Array.isArray(entry.accounts) ? entry.accounts.slice(0, MAX_ACCOUNTS) : []).flatMap((account) => accountOf(account, shift) ?? [])
    return [{
      id,
      provider,
      label: text(entry.label, 80) ?? id,
      state: entry.state as DeviceProviderState,
      ...(readAt !== undefined ? { readAt: shift(readAt) } : {}),
      accounts,
      ...(budgetLeft !== undefined ? { budgetLeft } : {}),
    }]
  })
  return { providers }
}

type Rpc = (method: string, params: Record<string, unknown>) => Promise<unknown>

/**
 * Reads `usage.limits` from a computer that lists it among its phone methods (`net.info`). An older computer, or one
 * that does not say, tells nothing; one that refuses this phone the read throws `UsageLimitsRefusedError`.
 */
export class SessionUsageLimits implements UsageLimitsApi {
  private offered?: Promise<boolean>

  constructor(private readonly rpc: Rpc, private readonly read_ = rpc, private readonly clock: () => number = Date.now) {}

  private offers(): Promise<boolean> {
    this.offered ??= this.rpc('net.info', {}).then(
      (info) => isObject(info) && Array.isArray(info.remote) && info.remote.includes(USAGE_LIMITS_METHOD),
      (error: unknown) => {
        this.offered = undefined
        throw error
      },
    )
    return this.offered
  }

  async read(): Promise<DeviceUsage | undefined> {
    if (!(await this.offers())) return undefined
    let reply: unknown
    try {
      reply = await this.read_(USAGE_LIMITS_METHOD, {})
    } catch (error) {
      // A refusal of this phone (no read grant, or the device revoked or disabled there): nothing it told stays.
      if (error instanceof NetError && REFUSALS.has(error.code)) throw new UsageLimitsRefusedError()
      if (error instanceof NetError && (error.code === 'unknown_method' || error.code === 'not_found')) return undefined
      throw error
    }
    const usage = parseDeviceUsage(reply, this.clock())
    if (!usage) throw new Error('The computer sent an unexpected answer to usage.limits.')
    return usage
  }
}
