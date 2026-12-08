import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { normalizeProviderId, ProviderIcon } from '../../src/ui/components/providerIcons'
import { inferModelBrand } from '../../src/ui/lib/modelVariants'

const markOf = (providerId: string) => {
  const { container } = render(<ProviderIcon providerId={providerId} size={20} />)
  const node = container.firstElementChild as HTMLElement
  return node.getAttribute('data-mark') ?? ''
}

describe('provider marks', () => {
  it('maps providers and models as the desktop does', () => {
    expect(normalizeProviderId('pi:openai')).toBe('openai')
    expect(normalizeProviderId('codex')).toBe('openai')
    expect(normalizeProviderId('antigravity')).toBe('antigravity')
    expect(normalizeProviderId('claude:work')).toBe('claude')
    expect(normalizeProviderId('pi:local-llamacpp')).toBe('local')
    expect(normalizeProviderId('cursor')).toBe('xai')
    expect(inferModelBrand('gpt-6.2-sol').brandId).toBe('openai')
    expect(inferModelBrand('gemini-4-neon').brandId).toBe('google')
    expect(inferModelBrand('claude-opus-4-8').brandId).toBe('anthropic')
  })

  it('draws GPT and Gemini marks, Claude in orange, and Mousse for a local or unknown model, never Meta', () => {
    expect(markOf('openai')).toMatch(/openai/)
    expect(markOf(inferModelBrand('gemini-4-neon').brandId)).toMatch(/google/)
    const { container } = render(<ProviderIcon providerId="claude" />)
    expect((container.firstElementChild as HTMLElement).style.backgroundColor).toBe('rgb(217, 119, 87)')
    expect(markOf('pi:local-llamacpp')).toBe('mousse')
    // qwen4 served by a local llama.cpp: its provider heading is Mousse's mark, never Meta's.
    expect(markOf('pi:local-llamacpp')).not.toBe('meta')
    expect(markOf('some-new-provider')).toBe('mousse')
  })
})
