import { render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { ModelSheet } from '../../src/ui/components/ComposerSheets'

const providers = [
  { id: 'claude', instanceId: 'pi:claude', label: 'Claude', models: [{ id: 'claude-opus-4-8', label: 'Claude Opus 4.8' }] },
  { id: 'openai', instanceId: 'pi:openai', label: 'OpenAI', models: [{ id: 'gpt-5.5', label: 'GPT 5.5' }] },
  { id: 'openai', instanceId: 'pi:openai-work', label: 'OpenAI (work)', models: [{ id: 'gpt-5.5', label: 'GPT 5.5' }] },
]

describe('Model picker sections', () => {
  it('heads each provider account with its mark, and names the account only where a provider has several', () => {
    render(<ModelSheet open onClose={() => undefined} providers={providers} favorites={new Set()} onToggleFavorite={() => undefined} onSelect={() => undefined} />)
    const menu = screen.getByRole('menu', { name: 'Models' })
    expect(within(menu).getAllByRole('heading').map((heading) => heading.textContent)).toEqual(['Claude', 'OpenAI', 'OpenAI (work)'])
    const claude = within(menu).getByRole('menuitemradio', { name: /Opus 4.8, Claude/ })
    expect(claude.textContent).not.toContain('Claude ·')
    const work = within(menu).getAllByRole('menuitemradio', { name: /GPT 5.5/ })[1]!
    expect(work.textContent).toContain('OpenAI (work)')
  })
})
