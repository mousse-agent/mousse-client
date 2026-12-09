import { describe, expect, it } from 'vitest'
import { subagentProviderId } from '../../src/ui/lib/subagentProvider'

describe('the provider a subagent’s logo shows', () => {
  const providers = [{ id: 'claude', instanceId: 'claude-work' }, { id: 'openai', instanceId: 'pi:openai' }, { id: 'anthropic' }]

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
})
