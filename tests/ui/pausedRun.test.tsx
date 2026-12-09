import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { PausedRunNotice } from '../../src/ui/components/PausedRunNotice'
import { describePausedRun, pauseLimitName, pauseWindowLabel } from '../../src/ui/lib/pausedRun'
import { pauseActionMessage } from '../../src/connection/computerSession'
import { NetError } from '../../src/net/errors'
import type { RunPause } from '../../src/connection/types'

afterEach(cleanup)

const NOW = Date.parse('2026-12-09T12:00:00')
const pause = (extra: Partial<RunPause> = {}): RunPause => ({ runId: 'r1', until: NOW + 2 * 3_600_000 + 15 * 60_000, estimated: false, autoResume: true, ...extra })

describe('paused run wording', () => {
  it('names the provider and the window that was hit', () => {
    expect(pauseWindowLabel('five_hour')).toBe('5-hour')
    expect(pauseWindowLabel('seven_day_opus')).toBe('7-day Opus')
    expect(pauseLimitName({ provider: 'claude', limitKind: 'five_hour' })).toBe("Claude's 5-hour limit")
    expect(pauseLimitName({ provider: 'openai-codex' })).toBe("ChatGPT's usage limit")
    expect(pauseLimitName({})).toBe('The usage limit')
    expect(pauseLimitName({ limitKind: 'five_hour' })).toBe('The 5-hour limit')
  })

  it('says when it resets and what happens next', () => {
    const auto = describePausedRun(pause({ provider: 'claude' }), NOW)
    expect(auto.title).toMatch(/^Usage limit reached · resumes /)
    expect(auto.detail).toBe("Claude's usage limit was reached. Continues by itself in 2h 15m.")

    const manual = describePausedRun(pause({ autoResume: false }), NOW)
    expect(manual.title).toMatch(/^Usage limit reached · resets /)
    expect(manual.detail).toContain('Tap Try now once it resets in 2h 15m')

    expect(describePausedRun(pause({ estimated: true, autoResume: false }), NOW)).toEqual({
      title: 'Usage limit reached · reset time unknown',
      detail: 'The usage limit was reached. No reset time was given. Tap Try now to continue.',
    })
    expect(describePausedRun(pause({ until: NOW - 60_000, autoResume: false, again: true }), NOW).title).toBe('Still limited · should have reset by now')
    expect(describePausedRun(pause({ until: NOW - 60_000, stale: true }), NOW).detail).toContain("won't continue by itself")
  })

  it('words a refused Try now or Cancel', () => {
    expect(pauseActionMessage(new NetError('conflict', 'not paused'), 'continue the run')).toBe('This run is no longer paused.')
    expect(pauseActionMessage(new NetError('unknown_method', ''), 'continue the run')).toBe('Update Mousse on the computer to continue the run from this phone.')
  })
})

describe('PausedRunNotice', () => {
  it('runs Try now and Cancel with the paused run, and shows a refusal', async () => {
    const onAction = vi.fn<(action: 'resume' | 'cancel', runId: string) => Promise<void>>()
    onAction.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('This run is no longer paused.'))
    render(<PausedRunNotice pause={pause({ provider: 'claude', limitKind: 'five_hour' })} queued onAction={onAction} />)
    expect(screen.getByTestId('paused-run').textContent).toContain("Claude's 5-hour limit was reached.")
    expect(screen.getByText('Messages you send wait until the run continues.')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Try now' }))
    expect(onAction).toHaveBeenCalledWith('resume', 'r1')
    await waitFor(() => expect((screen.getByRole('button', { name: 'Cancel run' }) as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel run' }))
    expect(onAction).toHaveBeenLastCalledWith('cancel', 'r1')
    expect((await screen.findByRole('alert')).textContent).toBe('This run is no longer paused.')
  })

  it('points to the computer when this phone cannot act', () => {
    render(<PausedRunNotice pause={pause()} queued={false} />)
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.getByText('Continue or cancel it in Mousse on the computer.')).toBeTruthy()
  })
})
