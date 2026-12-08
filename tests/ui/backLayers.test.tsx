import { act, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const back: Array<() => void> = []
vi.mock('@capacitor/app', () => ({
  App: {
    addListener: vi.fn((event: string, handler: () => void) => {
      if (event === 'backButton') back.push(handler)
      return Promise.resolve({ remove: vi.fn(async () => { back.splice(back.indexOf(handler), 1) }) })
    }),
    exitApp: vi.fn(async () => undefined),
  },
}))
vi.mock('@capacitor/core', async (original) => ({
  ...(await original<typeof import('@capacitor/core')>()),
  Capacitor: { isNativePlatform: () => true, getPlatform: () => 'android' },
}))

import { Sheet } from '../../src/ui/components/Sheet'
import { closeTopLayer, openLayerCount, resetBackLayers } from '../../src/ui/state/backLayers'
import { RouterProvider, useRouter } from '../../src/ui/state/router'

function Page() {
  const router = useRouter()
  const [outer, setOuter] = useState(false)
  const [inner, setInner] = useState(false)
  return (
    <div>
      <p>route {router.route.name}</p>
      <button onClick={() => setOuter(true)}>open outer</button>
      <Sheet open={outer} title="Outer" onClose={() => setOuter(false)}>
        <button onClick={() => setInner(true)}>open inner</button>
        <Sheet open={inner} title="Inner" onClose={() => setInner(false)}>inner body</Sheet>
      </Sheet>
    </div>
  )
}

const pressBack = () => act(() => { back.forEach((handler) => handler()) })

afterEach(() => resetBackLayers())

describe('Back closes only the top layer', () => {
  it('closes the inner sheet, then the outer one, then leaves the page', async () => {
    render(<RouterProvider initial={[{ name: 'home' }, { name: 'settings' }]}><Page /></RouterProvider>)
    await act(async () => undefined)
    act(() => screen.getByText('open outer').click())
    act(() => screen.getByText('open inner').click())
    expect(openLayerCount()).toBe(2)

    pressBack()
    expect(screen.queryByRole('dialog', { name: 'Inner' })).toBeNull()
    expect(screen.getByRole('dialog', { name: 'Outer' })).toBeTruthy()
    expect(screen.getByText('route settings')).toBeTruthy()

    pressBack()
    expect(screen.queryByRole('dialog', { name: 'Outer' })).toBeNull()
    expect(screen.getByText('route settings')).toBeTruthy()

    pressBack()
    expect(screen.getByText('route home')).toBeTruthy()
  })

  it('a sheet that cannot close still takes Back', () => {
    const onClose = vi.fn()
    render(<Sheet open title="Busy" dismissible={false} onClose={onClose}>busy</Sheet>)
    expect(closeTopLayer()).toBe(true)
    expect(onClose).not.toHaveBeenCalled()
  })

  it('Escape closes only the top sheet', () => {
    const outer = vi.fn()
    const inner = vi.fn()
    const { rerender } = render(<Sheet open title="A" onClose={outer}>a</Sheet>)
    rerender(<><Sheet open title="A" onClose={outer}>a</Sheet><Sheet open title="B" onClose={inner}>b</Sheet></>)
    act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })) })
    expect(inner).toHaveBeenCalledTimes(1)
    expect(outer).not.toHaveBeenCalled()
  })
})
