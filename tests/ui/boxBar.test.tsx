// The one bar above a message box (components/BoxBar.tsx): one row shows, the one that matters most; the rest are
// behind its count and open over the conversation.
//
// Inputs: nothing, one, several and a line that speaks for several; their order as they come and go; opened and closed
// by its button, a tap elsewhere, Escape, Back and a tap that leads somewhere; what failed.
import { useState, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { BOX_RANK, BoxAction, BoxBar, BoxRow, failedItem, linkItem, useWholeRow, type BoxBarItem } from '../../src/ui/components/BoxBar'
import { Sheet } from '../../src/ui/components/Sheet'
import { closeTopLayer, resetBackLayers } from '../../src/ui/state/backLayers'
import { installMatchMedia } from './helpers'

beforeEach(() => { installMatchMedia(); resetBackLayers() })
afterEach(() => { cleanup(); vi.restoreAllMocks() })

const bar = () => screen.queryByRole('region', { name: 'Above the message box' })
/** The rows on screen, the lowest first. */
const shown = () => [...document.querySelectorAll('.m-box-bar__row:not([hidden]) .m-box-row__title')].map((title) => title.textContent)
const item = (title: string, rank: number, extra: { onOpen?(): void; children?: ReactNode } = {}): BoxBarItem => ({ key: title, rank, row: <BoxRow icon={null} title={title} {...extra} /> })
const opened = () => screen.queryByRole('button', { name: 'Show less' }) !== null
const some = [item('Work', BOX_RANK.work), item('Reading', BOX_RANK.reading), item('Question', BOX_RANK.asks), item('Approval', BOX_RANK.approval)]

describe('the bar above the message box', () => {
  it('is not there with nothing to show, and has nothing to open with one thing', () => {
    const { rerender } = render(<BoxBar items={[undefined, false]} />)
    expect(bar()).toBeNull()
    rerender(<BoxBar items={[undefined, item('Work', BOX_RANK.work)]} />)
    expect(shown()).toEqual(['Work'])
    expect(within(bar()!).queryByRole('button')).toBeNull()
  })

  it('shows only what matters most and how many more there are, and all of them in that order when opened', () => {
    render(<BoxBar items={some} />)
    expect(shown()).toEqual(['Approval'])
    const more = screen.getByRole('button', { name: 'Show 3 more' })
    expect(more).toHaveTextContent('+3')
    expect(more).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(more)
    expect(shown()).toEqual(['Approval', 'Question', 'Reading', 'Work'])
    const less = screen.getByRole('button', { name: 'Show less' })
    expect(less).toHaveAttribute('aria-expanded', 'true')
    expect(document.getElementById(less.getAttribute('aria-controls')!)).toContainElement(screen.getByText('Work'))
    fireEvent.click(less)
    expect(shown()).toEqual(['Approval'])
  })

  it('keeps the order things of one rank came in, and lets the next one lead when the first goes', () => {
    const two = [item('First', BOX_RANK.asks), item('Second', BOX_RANK.asks), item('Work', BOX_RANK.work)]
    const { rerender } = render(<BoxBar items={two} />)
    expect(shown()).toEqual(['First'])
    rerender(<BoxBar items={two.slice(1)} />)
    expect(shown()).toEqual(['Second'])
    rerender(<BoxBar items={[...two.slice(1), item('Failed', BOX_RANK.failed)]} />)
    expect(shown()).toEqual(['Failed'])
  })

  it('keeps what a row was doing while it is out of sight', () => {
    function Counter() {
      const [count, setCount] = useState(0)
      return <BoxRow icon={null} title={`Counted ${count}`}><BoxAction onClick={() => setCount(count + 1)}>Count</BoxAction></BoxRow>
    }
    const counting: BoxBarItem = { key: 'counter', rank: BOX_RANK.asks, row: <Counter /> }
    const { rerender } = render(<BoxBar items={[counting]} />)
    fireEvent.click(screen.getByRole('button', { name: 'Count' }))
    // Something more pressing comes and goes.
    rerender(<BoxBar items={[counting, item('Approval', BOX_RANK.approval)]} />)
    expect(shown()).toEqual(['Approval'])
    expect(screen.queryByRole('button', { name: 'Count' })).toBeNull()
    rerender(<BoxBar items={[counting]} />)
    expect(shown()).toEqual(['Counted 1'])
  })

  it('closes on a tap elsewhere, Escape and Back, and not on a tap in it or in a sheet over it', () => {
    const open = () => fireEvent.click(screen.getByRole('button', { name: 'Show 3 more' }))
    render(<><p>Elsewhere</p><BoxBar items={some} /></>)
    open()
    fireEvent.pointerDown(screen.getByText('Reading'))
    expect(opened()).toBe(true)
    fireEvent.pointerDown(screen.getByText('Elsewhere'))
    expect(opened()).toBe(false)
    open()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(opened()).toBe(false)
    open()
    act(() => { expect(closeTopLayer()).toBe(true) })
    expect(opened()).toBe(false)
    // Closed, Back is the screen's again.
    expect(closeTopLayer()).toBe(false)
  })

  it('stays open under a sheet and a toast: a tap there is theirs', () => {
    render(<><BoxBar items={some} /><Sheet open title="Over it" onClose={vi.fn()}>Words</Sheet><div className="m-toaster">Not saved</div></>)
    fireEvent.click(document.querySelector('.m-box-bar__toggle')!)
    fireEvent.pointerDown(screen.getByText('Words'))
    fireEvent.pointerDown(screen.getByText('Not saved'))
    expect(document.querySelector('.m-box-bar')).toHaveAttribute('data-open')
  })

  it('keeps focus on its button as it opens and closes, also when a line speaks for the rows, and gives a sheet that button to come back to', async () => {
    const user = (button: HTMLElement) => { button.focus(); fireEvent.click(button) }
    const closed = { words: '2 more waiting for you', icon: null, count: 2 }
    function Asking() {
      const [open, setOpen] = useState(false)
      return <><BoxRow icon={null} title="Second" onOpen={() => setOpen(true)} /><Sheet open={open} title="Its sheet" onClose={() => setOpen(false)}>Words</Sheet></>
    }
    render(<BoxBar items={[{ ...item('First', BOX_RANK.asks), closed }, { key: 'second', rank: BOX_RANK.asks, row: <Asking />, closed }]} />)
    user(screen.getByRole('button', { name: 'Show all' }))
    expect(screen.getByRole('button', { name: 'Show less' })).toHaveFocus()
    user(screen.getByRole('button', { name: 'Show less' }))
    expect(screen.getByRole('button', { name: 'Show all' })).toHaveFocus()
    user(screen.getByRole('button', { name: 'Show all' }))
    user(screen.getByRole('button', { name: 'Second' }))
    expect(document.querySelector('.m-box-bar')).not.toHaveAttribute('data-open')
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Its sheet' })).getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Show all' })).toHaveFocus())
    // Focus elsewhere is left alone.
    const elsewhere = document.body.appendChild(document.createElement('input'))
    elsewhere.focus()
    fireEvent.click(screen.getByRole('button', { name: 'Show all' }))
    expect(elsewhere).toHaveFocus()
    elsewhere.remove()
  })

  it('goes out of the way when a tap on a row leads somewhere, and stays for a row’s button', () => {
    const go = vi.fn(), answer = vi.fn()
    render(<BoxBar items={[item('Approval', BOX_RANK.approval), item('Question', BOX_RANK.asks, { onOpen: go, children: <BoxAction onClick={answer}>Yes</BoxAction> })]} />)
    fireEvent.click(screen.getByRole('button', { name: 'Show 1 more' }))
    fireEvent.click(screen.getByRole('button', { name: 'Yes' }))
    expect(answer).toHaveBeenCalledOnce()
    expect(opened()).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Question' }))
    expect(go).toHaveBeenCalledOnce()
    expect(opened()).toBe(false)
  })

  it('does not open by itself for the next thing once it had nothing left to list', () => {
    const { rerender } = render(<BoxBar items={some} />)
    fireEvent.click(screen.getByRole('button', { name: 'Show 3 more' }))
    rerender(<BoxBar items={some.slice(0, 1)} />)
    expect(screen.queryByRole('button', { name: 'Show less' })).toBeNull()
    rerender(<BoxBar items={some} />)
    expect(shown()).toEqual(['Approval'])
  })

  it('lets one line speak for several while it is closed, counts only the others, and lists each when opened', () => {
    const closed = { words: '2 more waiting for you', icon: null, count: 2 }
    const asks = ['First', 'Second'].map((title) => ({ ...item(title, BOX_RANK.asks), closed }))
    const { rerender } = render(<BoxBar items={[...asks, item('Work', BOX_RANK.work)]} />)
    expect(shown()).toEqual(['2 more waiting for you'])
    expect(screen.getByRole('button', { name: 'Show 1 more' })).toBeInTheDocument()
    // The line itself opens it too.
    fireEvent.click(screen.getByRole('button', { name: '2 more waiting for you' }))
    expect(shown()).toEqual(['First', 'Second', 'Work'])
    fireEvent.click(screen.getByRole('button', { name: 'Show less' }))
    // Alone, there is still something to open.
    rerender(<BoxBar items={asks.slice(0, 1).map((ask) => ({ ...ask, closed: { ...closed, words: '1 more waiting for you', count: 1 } }))} />)
    expect(shown()).toEqual(['1 more waiting for you'])
    fireEvent.click(screen.getByRole('button', { name: 'Show all' }))
    expect(shown()).toEqual(['First'])
  })

  it('marks the words that show nowhere else, to be whole wherever there is room', () => {
    const only: BoxBarItem = { key: 'only', rank: BOX_RANK.held, row: <BoxRow icon={null} title="Paused" detail="What waits" full /> }
    const { rerender } = render(<BoxBar items={[only]} />)
    const row = () => screen.getByText('Paused').closest('.m-box-row')
    expect(row()).toHaveAttribute('data-full', 'all')
    rerender(<BoxBar items={[only, item('Work', BOX_RANK.work)]} />)
    expect(row()).toHaveAttribute('data-full', 'title')
    fireEvent.click(screen.getByRole('button', { name: 'Show 1 more' }))
    expect(row()).toHaveAttribute('data-full', 'all')
    expect(screen.getByText('Work').closest('.m-box-row')).not.toHaveAttribute('data-full')
  })

  it('tells a row whether all its buttons fit', () => {
    function Row() { return <BoxRow icon={null} title={useWholeRow() ? 'All of it' : 'The first button'} /> }
    const first: BoxBarItem = { key: 'row', rank: BOX_RANK.held, row: <Row /> }
    const { rerender } = render(<BoxBar items={[first]} />)
    expect(shown()).toEqual(['All of it'])
    rerender(<BoxBar items={[first, item('Work', BOX_RANK.work)]} />)
    expect(shown()).toEqual(['The first button'])
    fireEvent.click(screen.getByRole('button', { name: 'Show 1 more' }))
    expect(shown()).toEqual(['All of it', 'Work'])
  })

  it('leads with what failed until the person closes it, however long that takes', () => {
    vi.useFakeTimers()
    function Host() {
      const [error, setError] = useState<string | undefined>('Your message did not send.')
      return <BoxBar items={[item('Approval', BOX_RANK.approval), error ? failedItem('error', error, () => setError(undefined)) : undefined]} />
    }
    render(<Host />)
    act(() => { vi.advanceTimersByTime(60_000) })
    expect(shown()).toEqual(['Your message did not send.'])
    expect(screen.getByRole('alert')).toHaveTextContent('Your message did not send.')
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(shown()).toEqual(['Approval'])
    vi.useRealTimers()
  })

  it('catching up waits behind what is read; stopped, with its reason, it comes first', () => {
    const retry = vi.fn()
    expect(linkItem(false, undefined, retry)).toBeUndefined()
    const reading = item('Reading', BOX_RANK.reading)
    const { rerender } = render(<BoxBar items={[linkItem(true, undefined, retry), reading]} />)
    expect(shown()).toEqual(['Reading'])
    rerender(<BoxBar items={[linkItem(true, 'This chat stopped updating.', retry), reading]} />)
    expect(shown()).toEqual(['This chat stopped updating.'])
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(retry).toHaveBeenCalledOnce()
  })
})
