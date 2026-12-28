import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { attempt, READERS_NOT_READY, SendingCard } from '../../src/ui/groups/PrivateBox'
import { forgetPrivate, sendingOf, type PrivateSending } from '../../src/ui/groups/privateStore'

afterEach(() => { cleanup(); forgetPrivate() })

const sending: PrivateSending = {
  state: 'sending',
  audience: { readers: [{ memberId: 'jo', name: 'Jo', why: 'you' }, { memberId: 'kim', name: 'Kim', why: 'chosen' }], bots: [] },
  input: { clientMessageId: 'op1', text: 'See you Thursday', mentions: [], audienceVersion: 1, memberIds: ['kim'], botIds: [] },
}

it('says plainly that somebody chosen cannot read it yet, sent nothing, and keeps the words and the people', async () => {
  await attempt('club:dev', sending, () => Promise.reject({ code: 'readers_not_ready' }))
  // Not sent, not "may have been sent": the person may send it again, also with fewer people.
  expect(sendingOf('club:dev')).toMatchObject({ state: 'failed', input: { text: 'See you Thursday', memberIds: ['kim'] } })
  expect(sendingOf('club:dev')?.tried).toBeFalsy()
  render(<SendingCard slot="club:dev" again={vi.fn()} keep={vi.fn()} drop={vi.fn()} disabled={false} />)
  expect(screen.getByText(READERS_NOT_READY)).toBeInTheDocument()
  expect(screen.getByText('See you Thursday')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Keep as draft' })).toBeInTheDocument()
  expect(READERS_NOT_READY).not.toMatch(/Kim/)
})

it('says no more than "not sent" once the next try was refused for another reason', async () => {
  await attempt('club:dev', sending, () => Promise.reject({ code: 'readers_not_ready' }))
  await attempt('club:dev', sending, () => Promise.reject({ code: 'not_available' }))
  render(<SendingCard slot="club:dev" again={vi.fn()} drop={vi.fn()} disabled={false} />)
  expect(screen.getByText('This was not sent.')).toBeInTheDocument()
})

it('keeps why it was refused with the message itself, so a sign-out forgets it', async () => {
  await attempt('club:dev', sending, () => Promise.reject({ code: 'readers_not_ready' }))
  expect(sendingOf('club:dev')).toMatchObject({ state: 'failed', why: 'readers_not_ready' })
  forgetPrivate()
  expect(sendingOf('club:dev')).toBeUndefined()
})

it('forgets why the try before was refused once it goes again', async () => {
  await attempt('club:dev', sending, () => Promise.reject({ code: 'readers_not_ready' }))
  let during: unknown
  await attempt('club:dev', sendingOf('club:dev')!, async () => { during = sendingOf('club:dev'); return {} })
  expect(during).toMatchObject({ state: 'sending' })
  expect(during).not.toHaveProperty('why')
})
