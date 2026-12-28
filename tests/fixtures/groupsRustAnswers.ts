/**
 * Answers in exactly the form the Groups client (`crates/mousse-spaces-client/src/groups/`, spaces commit 737ab93c) builds
 * them. DERIVED BY READING THE RUST CODE, NOT RECORDED from a running client: each block names the function it follows.
 * Every ID and word is made up.
 */

/** 16-byte public IDs as lowercase hex, as `approvals.rs` `public` requires of a card. */
export const hex = (n: number) => n.toString(16).padStart(2, '0').repeat(16)
export const ids = {
  group: hex(1), channel: hex(2), conversation: hex(3), message: hex(4), approval: hex(5), approval2: hex(6), bot: hex(7),
  me: hex(8), owner: hex(9), asker: hex(10), kim: hex(11), request: hex(12), agreement: hex(13), role: hex(14),
}
export const place = { groupId: ids.group, channelId: ids.channel }

/** `roles.rs` `features`: `ownerTools` only when true, `private` only when known. */
export const features = {
  plain: { methods: ['groups.features', 'groups.audience', 'groups.roles.list', 'groups.rights.read'] },
  privateOn: { methods: ['groups.features', 'groups.audience'], private: true, ownerTools: true },
  privateOff: { methods: ['groups.features', 'groups.audience'], private: false },
}

/** `approvals.rs` `Audience` (serde, camelCase; `unconfirmed` skipped when none). */
const audience = {
  version: 2, everyone: false,
  readers: [{ memberId: ids.asker, name: 'Asha', why: 'started' }, { memberId: ids.me, name: 'Bo', why: 'bot_owner', botId: ids.bot }],
  bots: [{ botId: ids.bot, name: 'Notes' }], laterReadEarlier: false,
}

/** `approvals.rs` `card`, key order as in its `json!`, optional keys added after; files from `describe`. */
export const card = {
  groupId: ids.group, channelId: ids.channel, botId: ids.bot, askerId: ids.asker, askerName: 'Asha', messageId: ids.message,
  question: 'When is the review?', audience, approvalId: ids.approval, state: 'open', expires: 86_400_000 + 1_000, canToday: true,
  text: 'Thursday at ten.', files: [{ name: 'plan.pdf', bytes: 3, hiddenDetails: true }, { name: 'dot.png', bytes: 3, preview: 'data:image/png;base64,AAAA' }],
  digest: 'c'.repeat(64), conversationId: ids.conversation, botName: 'Notes', changed: ['readers'],
}
/** The same card once decided for today (`State::Today`, `until`), and one that found nothing (`Nothing::NotFound`). */
export const today = { ...card, state: 'today', canToday: false, until: 50_000 }
export const nothing = { ...card, approvalId: ids.approval2, state: 'nothing', canToday: false, text: '', files: [], nothing: 'not_found' }
/** `approvals.rs` `agreement`. */
export const agreement = {
  groupId: ids.group, agreementId: ids.agreement, kind: 'joined_role', memberId: ids.kim, abilityIds: ['answer'], botId: ids.bot, expectedVersion: 4, roleId: ids.role,
}

/** `requests.rs` `project`, one row per `Status` arm, as the asker sees them. */
const view = { ...place, requestId: ids.request, version: 3, messageId: ids.message, botId: ids.bot, askerId: ids.me, state: 'notice' }
export const requests = {
  plain: { ...view, state: 'waiting', can: ['cancel'] },
  confirm: {
    ...view, conversationId: ids.conversation, notice: 'confirm_passing_on', can: ['confirm'],
    confirm: { digest: 'd'.repeat(64), ability: 'See when I’m free', input: [{ label: 'Day', value: 'Thursday' }],
      receivers: [{ memberId: ids.kim, name: 'Kim', why: 'runs_computer' }], toBotId: ids.bot, expires: 9_000_000, as: 'asker' },
  },
  steered: { ...view, notice: 'steered_without_right', can: ['do_this_myself'] },
  privately: { ...view, notice: 'answered_privately', opens: ids.conversation, can: ['open_place'] },
  mayHaveRun: { ...view, notice: 'may_have_run', can: [] },
  waiting: { ...view, notice: 'waiting_for_owner', owner: ids.owner, can: ['cancel'] },
  ended: { ...view, notice: 'too_many', owner: ids.owner, can: [] },
  bare: { ...view, notice: 'other_reader_not_allowed', can: ['ask_privately'] },
}
/** `requests.rs` `change`: `groups.requests.cancel|confirm|mine` answer `{}`. */
export const changed = {}

/** `private.rs` `row`: `floor` always, `repliers` always, `last` without words, `readsFrom` only past 1. */
export const privateRow = {
  groupId: ids.group, channelId: ids.channel, conversationId: ids.conversation, startedBy: ids.me, head: '5', count: 5,
  // One's own messages no longer count as unread.
  unread: 0, repliers: [{ memberId: ids.me }, { memberId: ids.owner, botId: ids.bot }],
  audience: { version: 1, everyone: false, readers: [{ memberId: ids.me, name: 'Bo', why: 'you' }, { memberId: ids.owner, name: 'Cy', botId: ids.bot, why: 'bot_owner' }], bots: [{ botId: ids.bot, name: 'Notes' }], laterReadEarlier: false },
  under: ids.message, last: { memberId: ids.me }, floor: '0',
}
/** `private.rs` `channels`. */
export const privateChannels = { groupId: ids.group, memberId: ids.me, ownerId: ids.owner, channelIds: [ids.channel] }
