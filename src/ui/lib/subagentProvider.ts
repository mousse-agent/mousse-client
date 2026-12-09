// Which provider's logo a subagent shows, as the desktop's (renderer/components/SubagentAvatar.tsx and subagentStatus.ts
// `subagentIconId`, `threadProviderId`): the provider it was asked to run on, else (it inherited it) its parent
// thread's, else the generic mark. The thread view provides the thread's provider and the computer's providers once,
// for the rail above the composer and the subagent rows in the transcript.
import { createContext, useContext } from 'react'
import type { LlmProviderOption } from '../../connection/types'

export interface SubagentProviders {
  /** The provider the thread runs on (its model's, else the computer's default), for subagents that inherited it. */
  inherited?: string
  /** The computer's providers, to name the provider an account (`claude-work`) belongs to. */
  providers?: readonly Pick<LlmProviderOption, 'id' | 'instanceId'>[]
}

export const SubagentProvidersContext = createContext<SubagentProviders>({})

/**
 * The provider id whose logo a subagent shows: the one it runs on (`provider`, an instance id or a driver; an account
 * shows its provider's logo), else the thread's; '' (the generic mark) when neither is known.
 */
export function subagentProviderId(provider: string | undefined, { inherited, providers }: SubagentProviders): string {
  const own = provider?.trim()
  if (!own) return inherited ?? ''
  return providers?.find((entry) => entry.instanceId === own)?.id ?? own
}

/** `subagentProviderId` with the thread's providers; without `provider`, the thread's own (a runtime's own subagent). */
export function useSubagentProviderId(provider?: string): string {
  return subagentProviderId(provider, useContext(SubagentProvidersContext))
}
