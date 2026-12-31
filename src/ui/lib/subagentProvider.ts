// Which provider's logo a subagent shows, as the desktop's (renderer/components/SubagentAvatar.tsx and subagentStatus.ts
// `subagentIconId`, `threadProviderId`): the provider it was asked to run on, else (it inherited it) its parent
// thread's, else the generic mark. The thread view provides the thread's provider, the computer's providers and the
// thread's subagents once, for the bar above the message box, the subagent rows in the transcript and its notices about a
// subagent; each turn of the transcript uses the provider the computer recorded for it instead, and the generic mark
// where it recorded none.
import { createContext, createElement, useContext, useMemo, type ReactNode } from 'react'
import type { ChatItem, LlmProviderOption } from '../../connection/types'
import type { SubagentIdentity } from '../../connection/backgroundWork'
import { accountOf } from './providerListings'
import { mousseToolOf } from '../timeline/mousseTools'

export interface SubagentProviders {
  /** The account (instance id) the thread runs on (its model's, else the computer's default), for subagents that inherited it. */
  inherited?: string
  /** The computer's providers, to name the provider an account (`claude:work`) belongs to. */
  providers?: readonly Pick<LlmProviderOption, 'id' | 'instanceId'>[]
  /** The thread's subagents, running or finished, by their thread: a notice about one shows its logo. */
  subagents?: ReadonlyMap<string, SubagentIdentity>
  /**
   * The provider the turn that started each subagent ran on, by the subagent's thread, where the transcript holds the
   * call that started it and the computer recorded that turn's provider: what a subagent that inherited it runs on.
   */
  started?: ReadonlyMap<string, string>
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
  return accountOf(providers ?? [], id)?.id ?? id
}

/** `subagentProviderId` with the thread's providers; without `provider`, the thread's own (a runtime's own subagent). */
export function useSubagentProviderId(provider?: string, elsewhere = false): string {
  return subagentProviderId(provider, useContext(SubagentProvidersContext), elsewhere)
}

/**
 * The logo of the thread's subagent whose thread is `childThreadId`, found in the computer's list of them; '' (the
 * generic mark) wherever the phone can't be sure:
 * - not in the list;
 * - on another computer, or deleted (its row no longer says where it ran), unless its id names its provider anywhere;
 * - inherited its parent's provider, unless the turn that started it is in the transcript with a recorded provider.
 */
export function useListedSubagentProviderId(childThreadId: string | undefined): string {
  const context = useContext(SubagentProvidersContext)
  const listed = childThreadId ? context.subagents?.get(childThreadId) : undefined
  if (!listed) return ''
  if (listed.computer || listed.removed) return subagentProviderId(listed.provider, context, true)
  const own = listed.provider ?? context.started?.get(listed.childThreadId)
  return own ? subagentProviderId(own, context) : ''
}

/** Mousse's calls that start a subagent: `thread_create` of kind "subagent", and the older names for it. */
const STARTS = new Set(['delegate_task', 'create_subagent'])

/** The thread of the subagent a transcript row started, as the computer recorded the call's result; else undefined. */
export function startedSubagent(item: ChatItem): string | undefined {
  const tool = mousseToolOf(item.tool)
  if (!tool || item.status === 'error' || !(STARTS.has(tool) || (tool === 'thread_create' && item.tool?.input?.kind === 'subagent'))) return undefined
  const output = item.tool?.output
  if (typeof output !== 'object' || output === null || Array.isArray(output)) return undefined
  const result = output as Record<string, unknown>
  return result.started !== false && typeof result.childThreadId === 'string' && result.childThreadId ? result.childThreadId : undefined
}

/** For `SubagentProviders.started`: each subagent a turn with a recorded provider (`ran`, by turn) started. */
export function subagentStarts(turns: readonly { replies: readonly ChatItem[] }[], ran: readonly (string | undefined)[]): Map<string, string> {
  const started = new Map<string, string>()
  turns.forEach((turn, index) => {
    const provider = ran[index]
    if (!provider) return
    for (const item of turn.replies) {
      const child = startedSubagent(item)
      if (child && !started.has(child)) started.set(child, provider)
    }
  })
  return started
}

/**
 * The provider each turn ran on, from what the computer recorded: its user message's `modelSelection`, else the model
 * switch it opened with (the computer writes one at the start of a turn that runs on another model), else the turn
 * before's. A turn before any record gives none: its rows show the generic mark, never a guess.
 *
 * A fork's or merge back's marker is not a switch: it sits after the conversation it ends (a fork's, after the turns
 * it carries, whose `modelSelection` the computer drops), so it names the provider only of the turns after it.
 */
export function turnProviders(turns: readonly { user?: ChatItem; replies: readonly ChatItem[] }[]): (string | undefined)[] {
  let current: string | undefined
  return turns.map((turn) => {
    const marks = turn.replies.filter((item) => item.kind === 'handoff' && item.modelProvider)
    const at = turn.user?.modelProvider ?? marks.find((item) => !item.handoff?.transfer)?.modelProvider ?? current
    current = marks.at(-1)?.modelProvider ?? at
    return at
  })
}

/**
 * A turn's subagent rows show the provider it ran on, where the computer recorded one, and the generic mark where it
 * recorded none: never the thread's provider now, which may not be the one that turn ran on. With `started`
 * (`subagentStarts`), its notices about a subagent that inherited its provider show the one it started on.
 */
export function TurnProvider({ provider, started, children }: { provider?: string; started?: ReadonlyMap<string, string>; children: ReactNode }) {
  const thread = useContext(SubagentProvidersContext)
  const value = useMemo(() => {
    const { inherited: _now, ...rest } = thread
    return { ...rest, ...(provider ? { inherited: provider } : {}), ...(started?.size ? { started } : {}) }
  }, [thread, provider, started])
  return createElement(SubagentProvidersContext.Provider, { value }, children)
}
