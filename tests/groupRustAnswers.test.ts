import { describe, expect, it, vi } from 'vitest'
import { checkedAnswer } from '../src/ui/groups/permissionAnswers'
import { permissionTrouble } from '../src/ui/groups/permissionCalls'
import { privateClient } from '../src/ui/groups/privateClient'
import { agreement, card, changed, features, hex as hexOf, ids, nothing, place, privateChannels, privateRow, requests, today } from './fixtures/groupsRustAnswers'

const cannotCheck = expect.objectContaining({ code: 'cannot_check' })

describe('the Groups client’s answers, in the form its Rust code makes them', () => {
  it.each(Object.entries(features))('takes groups.features with `private` and `ownerTools` as they come: %s', (_, answer) => {
    expect(checkedAnswer('groups.features', { groupId: ids.group }, structuredClone(answer)).methods).toEqual(answer.methods)
  })

  it('takes the owner’s cards and agreements whole, asked for without a Group', () => {
    const answer = { cards: [card, today, nothing], agreements: [agreement] }
    expect(checkedAnswer('groups.approvals.list', {}, structuredClone(answer))).toEqual(answer)
  })

  it('takes a decision only for the card it was made for: a late answer about another card shows nothing', () => {
    const input = { approvalId: ids.approval, opId: 'op1', digest: card.digest, decision: 'today' as const }
    expect(checkedAnswer('groups.approvals.decide', input, structuredClone(today))).toEqual(today)
    expect(() => checkedAnswer('groups.approvals.decide', { ...input, approvalId: ids.approval2 }, structuredClone(today))).toThrow(cannotCheck)
    expect(() => checkedAnswer('groups.approvals.end', { approvalId: ids.approval2, opId: 'op2' }, structuredClone(card))).toThrow(cannotCheck)
  })

  it('takes a changed answer as the new card it is', () => {
    const revised = { ...card, approvalId: ids.approval2, text: 'Friday.', changed: ['text'] }
    expect(checkedAnswer('groups.approvals.revise', { approvalId: ids.approval, opId: 'op3', digest: card.digest, text: 'Friday.' }, structuredClone(revised))).toEqual(revised)
  })

  it('shows a request in every form the client projects it, none left out', () => {
    const rows = Object.values(requests).map((one, n) => ({ ...one, requestId: `${ids.request.slice(0, 30)}${n.toString(16).padStart(2, '0')}` }))
    expect(checkedAnswer('groups.requests.list', { ...place, conversationId: ids.conversation }, { requests: structuredClone(rows) })).toEqual({ requests: rows })
  })

  it('takes `{}` for a cancel, a confirmation and a do-it-myself', () => {
    const input = { groupId: ids.group, requestId: ids.request, opId: 'op4' }
    expect(checkedAnswer('groups.requests.cancel', input, structuredClone(changed))).toEqual({})
    expect(checkedAnswer('groups.requests.confirm', { ...input, digest: 'd'.repeat(64), yes: true }, structuredClone(changed))).toEqual({})
    expect(checkedAnswer('groups.requests.mine', input, structuredClone(changed))).toEqual({})
  })

  it('says plainly why an OK did not go: a right taken away since the card, an old digest, the end of the day', () => {
    expect(permissionTrouble({ code: 'approval_void' })).toBe('Something changed, so this was not sent. Check it again.')
    expect(permissionTrouble({ code: 'stale_revision' })).toBe('Someone else changed this. Nothing was saved.')
    expect(permissionTrouble({ code: 'expired' })).toBe('This has ended. Nothing was sent.')
    expect(permissionTrouble({ code: 'not_available' })).toBe('This isn’t available.')
  })

  it('says plainly that a full record stored nothing (`limit`, client 43d6aaa)', () => {
    expect(permissionTrouble({ code: 'limit' })).toBe('There’s no room to save this in the Group right now. Nothing was changed.')
  })

  it('takes a void card without the time it had left (client 43d6aaa leaves `until` out)', () => {
    const { until: _, ...voided } = { ...today, state: 'void' }
    expect(checkedAnswer('groups.approvals.list', {}, { cards: [structuredClone(voided)], agreements: [] }).cards[0]).toEqual(voided)
  })

  it('takes receipts as `receipt_log.rs` pages them, with the cursor it makes', () => {
    const line = (n: number, result: string) => ({ id: hexOf(20 + n), at: 1_000 + n, askerId: ids.kim, botIds: [ids.bot], ability: 'free_busy', result })
    const page = { receipts: [line(1, 'read'), line(2, 'sent_with_ok')], next: `${'0'.repeat(14)}2a${'f'.repeat(32)}` }
    expect(checkedAnswer('groups.receipts.list', { groupId: ids.group, botId: ids.bot }, structuredClone(page))).toEqual(page)
    expect(checkedAnswer('groups.receipts.list', { groupId: ids.group, botId: ids.bot, cursor: page.next }, { receipts: [line(3, 'done')] })).toEqual({ receipts: [line(3, 'done')] })
  })
})

describe('private conversations, from the client’s own rows', () => {
  const started = hexOf(15)
  const input = {
    groupId: ids.group, channelId: ids.channel, under: ids.message, memberIds: [], botIds: [ids.bot],
    clientMessageId: 'op5', text: 'Hi', mentions: [ids.bot], audienceVersion: 1,
  }
  function client({ startFails }: { startFails?: string } = {}) {
    let done: unknown = null
    const rows = [structuredClone(privateRow)]
    const send = vi.fn(async (method: string, about: any): Promise<any> => {
      if (method === 'groups.private.channels') return structuredClone(privateChannels)
      if (method === 'groups.private.list') return { conversations: structuredClone(rows) }
      if (method === 'groups.private.preview') return structuredClone(privateRow.audience)
      if (method === 'groups.private.status') return structuredClone(done)
      if (method === 'groups.private.start') {
        if (startFails === 'readers_not_ready') throw { code: startFails }
        rows.push({ ...structuredClone(privateRow), conversationId: started, count: 1, head: '1', repliers: [{ memberId: ids.me }] })
        // `private.rs` `confirmed`, with `unsealed`.
        done = { intent: { kind: 'start', input: structuredClone(about) }, conversationId: started,
          receipt: { ...place, clientMessageId: about.clientMessageId, messageId: hexOf(16), sequence: '1' },
          unsealedDevices: [{ memberId: ids.owner, devicePublicKey: 'e'.repeat(64) }] }
        if (startFails) throw { code: startFails }
        return structuredClone(done)
      }
      throw { code: 'not_available' }
    })
    return privateClient(send as never)
  }

  it('lists a conversation with one’s own messages not unread, and who wrote last without their words', async () => {
    const answer = await client().request('groups.private.list', { groupId: ids.group })
    const checked = checkedAnswer('groups.private.list', { groupId: ids.group }, answer)
    expect(checked.conversations).toHaveLength(1)
    expect(checked.conversations[0]).toMatchObject({ conversationId: ids.conversation, unread: 0, last: { memberId: ids.me, text: '' } })
  })

  it('starts one when the answer was lost and the client kept it', async () => {
    const answer = await client({ startFails: 'timeout' }).request('groups.private.start', input)
    const checked = checkedAnswer('groups.private.start', input, answer)
    expect(checked.conversation.conversationId).toBe(started)
    expect(checked.receipt).toEqual({ ...place, clientMessageId: 'op5', messageId: hexOf(16), sequence: '1' })
  })

  it('passes on the refusal of a reader with no device that can read it, as it is', async () => {
    await expect(client({ startFails: 'readers_not_ready' }).request('groups.private.start', input)).rejects.toEqual({ code: 'readers_not_ready' })
  })

  it('says plainly that adding people was refused for it, naming nobody', () => {
    expect(permissionTrouble({ code: 'readers_not_ready' })).toBe('Somebody you chose hasn’t opened this Group on a device yet, so they can’t read it. Nothing was changed.')
  })
})

describe('people added to a conversation', () => {
  it('passes on the refusal of a reader with no device that can read it, as it is', async () => {
    const send = vi.fn(async (method: string): Promise<any> => {
      if (method === 'groups.private.channels') return structuredClone(privateChannels)
      if (method === 'groups.private.list') return { conversations: [structuredClone(privateRow)] }
      if (method === 'groups.private.status') return null
      if (method === 'groups.private.people') throw { code: 'readers_not_ready' }
      throw { code: 'not_available' }
    })
    const input = { groupId: ids.group, conversationId: ids.conversation, opId: 'op6', audienceVersion: 1, memberIds: [ids.kim], botIds: [] }
    await expect(privateClient(send as never).request('groups.private.people', input)).rejects.toEqual({ code: 'readers_not_ready' })
  })
})

describe('one’s own messages', () => {
  it('are never unread: a conversation where all were one’s own lists none unread', async () => {
    const send = vi.fn(async (method: string): Promise<any> => {
      if (method === 'groups.private.channels') return structuredClone(privateChannels)
      if (method === 'groups.private.list') return { conversations: [{ ...structuredClone(privateRow), repliers: [{ memberId: ids.me }], unread: 0 }] }
      throw { code: 'not_available' }
    })
    const answer = await privateClient(send as never).request('groups.private.list', { groupId: ids.group })
    expect(checkedAnswer('groups.private.list', { groupId: ids.group }, answer).conversations[0]!.unread).toBe(0)
  })
})
