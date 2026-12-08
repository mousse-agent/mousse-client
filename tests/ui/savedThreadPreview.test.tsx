import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { SavedThreadPreview, useSavedThread } from '../../src/ui/screens/SavedThreadPreview'
import type { ChatItem, MousseConnection } from '../../src/connection/types'

const items: ChatItem[] = [
  { id: 'm1', role: 'user', text: 'Saved question', createdAt: 1 },
  { id: 'm2', role: 'assistant', text: 'Saved answer', createdAt: 2 },
] as ChatItem[]

function Host({ connection }: { connection: MousseConnection }) {
  const saved = useSavedThread(connection, 'studio', 't1', true)
  return saved ? <SavedThreadPreview threadId="t1" items={saved} computerName="Studio" /> : <p>Connecting</p>
}

describe('saved thread preview', () => {
  it('draws a copy held in memory on the first render, with the computer still connecting', () => {
    const connection = { savedThread: () => items } as unknown as MousseConnection
    render(<Host connection={connection} />)
    expect(screen.getByText('Saved answer')).toBeTruthy()
    expect(screen.getByText('Connecting to Studio…')).toBeTruthy()
  })

  it('draws a copy read from storage once it is read', async () => {
    const connection = { savedThread: () => Promise.resolve(items) } as unknown as MousseConnection
    render(<Host connection={connection} />)
    expect(screen.getByText('Connecting')).toBeTruthy()
    expect(await screen.findByText('Saved question')).toBeTruthy()
  })
})
