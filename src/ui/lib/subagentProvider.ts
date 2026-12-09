// Which provider's logo a subagent shows, as the desktop's (renderer/components/SubagentAvatar.tsx and subagentStatus.ts
// `subagentIconId`, `threadProviderId`): the provider it was asked to run on, else (it inherited it) its parent
// thread's, else the generic mark. The thread view provides the thread's provider and the computer's providers once,
// for the rail above the composer and the subagent rows in the transcript; each turn of the transcript narrows the
// thread's provider to the one that turn ran on.
import { createContext, createElement, useContext, useMemo, type ReactNode } from 'react'
import type { ChatItem, LlmProviderOption } from '../../connection/types'
import { listingFor } from './providerListings'

export interface SubagentProviders {
  /** The provider the thread runs on (its model's, else the computer's default), for subagents that inherited it. */
  inherited?: string
  /** The computer's providers, to name the provider an account (`claude:work`) belongs to. */
  providers?: readonly Pick<LlmProviderOption, 'id' | 'instanceId'>[]
}

export const SubagentProvidersContext = createContext<SubagentProviders>({})

/**
 * An instance id that names its provider on any computer: a provider's built-in one (`claude`, `codex`), a pi-ai
 * provider's (`pi:openai`) or an added one (`<driver>:<slug>`), as the desktop makes them (mms/harness/instances.ts).
 */
const SELF_NAMED = /^(?:(?:claude|codex|antigravity|cursor|opencode|grok)(?::[\w.-]+)?|(?:pi|acp):[\w.-]+)$/

/**
 * The provider id whose logo a subagent shows: the one it runs on (`provider`, an instance id or a driver; an account
 * shows its provider's logo), else the thread's; '' (the generic mark) when neither is known.
 *
 * A subagent on another computer (`elsewhere`) runs on that computer's providers, which this phone does not read: its
 * logo comes from an instance id that names its provider, and is the generic mark otherwise, or when it runs on that
 * computer's default. Never this computer's providers or its thread's provider.
 */
export function subagentProviderId(provider: string | undefined, { inherited, providers }: SubagentProviders, elsewhere = false): string {
  const own = provider?.trim()
  if (elsewhere) return own && SELF_NAMED.test(own) ? own : ''
  const id = own || inherited?.trim()
  if (!id) return ''
  return listingFor(providers ?? [], undefined, id)?.id ?? id
}

/** `subagentProviderId` with the thread's providers; without `provider`, the thread's own (a runtime's own subagent). */
export function useSubagentProviderId(provider?: string, elsewhere = false): string {
  return subagentProviderId(provider, useContext(SubagentProvidersContext), elsewhere)
}

/**
 * The provider each turn ran on, from what the computer recorded: its user message's `modelSelection`, else the model
 * switch it opened with (the computer writes one at the start of a turn that runs on another model), else the turn
 * before's. Turns older than any record ran on what the first record started from: the provider the first switch left,
 * or the first turn's own. A thread with no record at all gives none, and its rows show the thread's current provider.
 *
 * A fork's or merge back's marker is not a switch: it sits after the conversation it ends (a fork's, after the turns
 * it carries, whose `modelSelection` the computer drops), so it names the provider only of the turns after it. A fork's
 * marker also says what the conversation it carries came from, for those turns when nothing else does.
 */
export function turnProviders(turns: readonly { user?: ChatItem; replies: readonly ChatItem[] }[]): (string | undefined)[] {
  let current: string | undefined
  let before: string | undefined
  const ran = turns.map((turn) => {
    const marks = turn.replies.filter((item) => item.kind === 'handoff' && item.modelProvider)
    const opened = marks.find((item) => !item.handoff?.transfer)
    const forked = marks.find((item) => item.handoff?.transfer === 'fork')
    const at = turn.user?.modelProvider ?? opened?.modelProvider ?? current ?? forked?.switchedFrom
    if (current === undefined && at !== undefined) before = opened?.switchedFrom ?? at
    current = marks.at(-1)?.modelProvider ?? at
    return at
  })
  for (let index = 0; index < ran.length && ran[index] === undefined; index++) ran[index] = before
  return ran
}

/** A turn's subagent rows show the provider it ran on, where the computer recorded one. */
export function TurnProvider({ provider, children }: { provider?: string; children: ReactNode }) {
  const thread = useContext(SubagentProvidersContext)
  const value = useMemo(() => (provider ? { ...thread, inherited: provider } : thread), [thread, provider])
  return createElement(SubagentProvidersContext.Provider, { value }, children)
}
