import { describe, expect, it } from 'vitest'
import type { ChatItem } from '../../src/connection/types'
import { subagentProviderId, turnProviders } from '../../src/ui/lib/subagentProvider'

describe('the provider a subagent’s logo shows', () => {
  const providers = [{ id: 'claude', instanceId: 'claude-work' }, { id: 'openai', instanceId: 'pi:openai' }, { id: 'anthropic', instanceId: 'pi:anthropic' }]

  it('is the provider it runs on: an account shows its provider’s logo, an unknown one its own id', () => {
    expect(subagentProviderId('claude-work', { inherited: 'openai', providers })).toBe('claude')
    expect(subagentProviderId('pi:openai', { providers })).toBe('openai')
    // A driver, or an account of another computer, is drawn from its own id.
    expect(subagentProviderId('codex', { inherited: 'anthropic', providers })).toBe('codex')
    expect(subagentProviderId('zai-coding', {})).toBe('zai-coding')
  })

  it('is its thread’s provider when it inherited it, and the generic mark when neither is known', () => {
    expect(subagentProviderId(undefined, { inherited: 'anthropic', providers })).toBe('anthropic')
    expect(subagentProviderId('  ', { inherited: 'openai' })).toBe('openai')
    expect(subagentProviderId(undefined, { providers })).toBe('')
  })

  it('on another computer, comes only from an instance id that names its provider, never from this computer or the thread', () => {
    // Built-in, pi-ai and added instance ids name their provider on any computer.
    expect(subagentProviderId('codex', { inherited: 'claude', providers }, true)).toBe('codex')
    expect(subagentProviderId('pi:openai', { inherited: 'claude' }, true)).toBe('pi:openai')
    expect(subagentProviderId('claude:work', { inherited: 'openai' }, true)).toBe('claude:work')
    // That computer's default, or an id this phone cannot read there: the generic mark, not this thread's provider.
    expect(subagentProviderId(undefined, { inherited: 'claude', providers }, true)).toBe('')
    expect(subagentProviderId('claude-work', { inherited: 'openai', providers }, true)).toBe('')
  })
})

describe('the provider each turn ran on', () => {
  const user = (modelProvider?: string): ChatItem => ({ id: `u${modelProvider}`, role: 'user', text: 'Go', createdAt: 1, ...(modelProvider ? { modelProvider } : {}) })
  const switched = (from: string, to: string): ChatItem => ({ id: `h${to}`, role: 'system', kind: 'handoff', text: '', createdAt: 1, handoff: { to }, modelProvider: to, switchedFrom: from })

  it('follows what the computer recorded: a turn’s own selection, the switch it opened with, else the turn before', () => {
    expect(turnProviders([
      { user: user('claude'), replies: [] },
      { user: user(), replies: [] },
      { user: user('codex'), replies: [switched('claude', 'codex')] },
      { user: user(), replies: [switched('codex', 'anthropic')] },
      { replies: [] },
    ])).toEqual(['claude', 'claude', 'codex', 'anthropic', 'anthropic'])
  })

  it('gives turns before any record nothing, whatever a later switch left', () => {
    expect(turnProviders([{ user: user(), replies: [] }, { user: user(), replies: [switched('claude', 'codex')] }])).toEqual([undefined, 'codex'])
    expect(turnProviders([{ user: user(), replies: [] }, { user: user('codex'), replies: [] }])).toEqual([undefined, 'codex'])
    expect(turnProviders([{ user: user(), replies: [] }])).toEqual([undefined])
  })

  it('never gives a fork’s carried turns the fork’s provider: its marker names the turns after it', () => {
    const marker = (transfer: 'fork' | 'merge_back', from: string, to: string): ChatItem => ({ ...switched(from, to), id: `${transfer}${to}`, handoff: { status: 'Forked from Draft', to, transfer } })
    // The carried Claude turns lost their `modelSelection`, so nothing says what they ran on; the fork, on Codex, starts
    // after its marker.
    expect(turnProviders([
      { user: user(), replies: [] },
      { user: user(), replies: [marker('fork', 'claude', 'codex')] },
      { user: user('codex'), replies: [] },
      { user: user(), replies: [] },
    ])).toEqual([undefined, undefined, 'codex', 'codex'])
    // Carried turns with a record of their own keep it.
    expect(turnProviders([
      { user: user(), replies: [switched('claude', 'antigravity')] },
      { user: user(), replies: [marker('fork', 'claude', 'codex')] },
      { user: user(), replies: [] },
    ])).toEqual(['antigravity', 'antigravity', 'codex'])
    // A merge back names what came back from the child, not what the parent's earlier turns ran on.
    expect(turnProviders([
      { user: user(), replies: [] },
      { user: user(), replies: [marker('merge_back', 'codex', 'claude')] },
      { user: user(), replies: [] },
    ])).toEqual([undefined, undefined, 'claude'])
  })
})
