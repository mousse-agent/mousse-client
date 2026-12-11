import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { Sheet } from '../../src/ui/components/Sheet'
import { pushBackLayer, resetBackLayers } from '../../src/ui/state/backLayers'

class TestPointerEvent extends MouseEvent {
  readonly isPrimary: boolean
  readonly pointerId: number
  constructor(type: string, init: PointerEventInit = {}) {
    super(type, init)
    this.isPrimary = init.isPrimary ?? true
    this.pointerId = init.pointerId ?? 1
  }
}

afterEach(() => {
  cleanup()
  resetBackLayers()
  vi.unstubAllGlobals()
})

describe('Sheet focus', () => {
  it('keeps Tab inside while a layer that takes Back but not the focus is on top, such as expanded notifications', () => {
    render(
      <>
        <button type="button">Behind</button>
        <Sheet open title="Pick" onClose={vi.fn()}><button type="button">Inside</button></Sheet>
      </>
    )
    let remove = () => {}
    act(() => { remove = pushBackLayer(() => undefined) })
    screen.getByRole('button', { name: 'Behind' }).focus()
    fireEvent.keyDown(document, { key: 'Tab' })
    const sheet = screen.getByRole('dialog', { name: 'Pick' })
    expect(sheet.contains(document.activeElement)).toBe(true)
    expect(document.activeElement).toBe(within(sheet).getByRole('button', { name: 'Close' }))
    act(() => remove())
  })

  it('lets only the newest sheet hold Tab when one opens over another', () => {
    render(
      <>
        <Sheet open title="Under" onClose={vi.fn()}><button type="button">Under button</button></Sheet>
        <Sheet open title="Over" onClose={vi.fn()}><button type="button">One</button><button type="button">Two</button></Sheet>
      </>
    )
    const one = screen.getByRole('button', { name: 'One' })
    one.focus()
    fireEvent.keyDown(document, { key: 'Tab' })
    expect(document.activeElement).toBe(one)
  })
})

describe('Sheet swipe', () => {
  it('settles back when swiping turns off mid-drag, such as when the sheet goes busy', () => {
    if (typeof window.PointerEvent === 'undefined') vi.stubGlobal('PointerEvent', TestPointerEvent)
    const sheet = (dismissible: boolean) => <Sheet open swipeToClose dismissible={dismissible} title="Pick" onClose={vi.fn()}><p>Body</p></Sheet>
    const { rerender } = render(sheet(true))
    const area = screen.getByTestId('sheet-swipe')
    fireEvent.pointerDown(area, { isPrimary: true, pointerId: 1, clientY: 100 })
    fireEvent.pointerMove(area, { isPrimary: true, pointerId: 1, clientY: 160 })
    const panel = screen.getByRole('dialog', { name: 'Pick' })
    expect(panel.style.transform).toBe('translateY(60px)')
    rerender(sheet(false))
    expect(panel.style.transform).toBe('')
  })
})
