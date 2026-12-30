// A personal bot of the asking member, through any `ask(op, input)`: the server job's native client over its pipe, or
// the phone's own client through the app's plugin. Made-up data only: a bot named "Pantry Helper", five numbered skills
// (the first three on), and a short description, all within the old caps (main's client has no `bot-text-uncapped`).
import { randomBytes } from 'node:crypto'
import { Failed } from './spaces.mjs'

export const SKILLS = [1, 2, 3, 4, 5].map((n) => ({ id: `skill-${n}`, text: `Skill ${n}`, on: n <= 3 }))
export const ABOUT_SAVED = 'Keeps the pantry list, orders flour on Mondays and says when the yeast runs low.'
/** A description of exactly 3,000 characters, past the old cap of 2,000: made-up pantry notes, ending in a full stop. */
export const ABOUT_LONG = (() => {
  let text = ''
  for (let n = 1; text.length < 3000; n++) text += `Pantry note ${n}: rye on Tuesday, oats on Friday. `
  return text.slice(0, 2998).trimEnd().padEnd(2999, 'x') + '.'
})()
/** Every ability an owner's device announces here, as a desktop whose readers take more does. */
export const ABILITIES = ['approvals-uncapped', 'bot-text-uncapped', 'receipts-uncapped']

const hex = (bytes) => randomBytes(bytes).toString('hex')

/** One call, its failure said with the operation and the client's exact code. */
async function call(ask, op, input) {
  try {
    return await ask(op, input)
  } catch (error) {
    throw new Failed(`${op} was refused: ${error?.code ?? error?.message ?? error}`)
  }
}

/**
 * Adds a personal bot of the asking member to `channelId`: SKILLS chosen (three on), a short about, and no grants (so
 * `answer` starts at Only me). Gives its botId.
 */
export async function addOwnBot(ask, { groupId, channelId, name = 'Pantry Helper' }) {
  const snapshot = await call(ask, 'groups.personal.list', { groupId })
  if (typeof snapshot?.snapshotId !== 'string' || typeof snapshot.owner !== 'string') throw new Failed(`groups.personal.list answered ${JSON.stringify(snapshot).slice(0, 300)}`)
  const add = {
    groupId, channelId, mousseBotId: `pantry-${hex(8)}`, opId: hex(16), snapshotId: snapshot.snapshotId, rolesVersion: snapshot.rolesVersion,
    // The desktop's consent digest; nothing here checks it but its form.
    digest: hex(32),
    admission: { owner: snapshot.owner, name, about: 'Keeps the pantry list.', skills: SKILLS, grants: [] },
  }
  let answer
  try {
    answer = await ask('groups.personal.add', add)
  } catch (error) {
    // No answer: where it stands is asked once, never sent again.
    if ((error?.code ?? '') !== 'uncertain') throw new Failed(`groups.personal.add was refused: ${error?.code ?? error?.message ?? error}`)
    answer = await call(ask, 'groups.personal.status', { groupId, opId: add.opId, digest: add.digest })
    if (answer?.state !== 'committed') throw new Failed(`groups.personal.add had no answer, and its status is ${JSON.stringify(answer)}`)
  }
  if (!/^[0-9a-f]{32}$/.test(answer?.botId ?? '')) throw new Failed(`groups.personal.add answered ${JSON.stringify(answer).slice(0, 300)}`)
  return { botId: answer.botId }
}

/** The sheet of `botId` as the client reads it, checked to be this member's own personal bot. */
export async function readOwn(ask, { groupId, botId }) {
  const read = await call(ask, 'groups.rights.read', { groupId, botId })
  if (read?.personal !== true || read.canEdit !== true || !Array.isArray(read.skills) || !Array.isArray(read.abilities)) throw new Failed(`groups.rights.read answered ${JSON.stringify(read).slice(0, 300)}`)
  return read
}

/** The about as given, and each skill on or off as SKILLS chose it. */
export function intact(read, about) {
  const problems = []
  if (read.about !== about) problems.push(`about is ${JSON.stringify(read.about)}, not ${JSON.stringify(about)}`)
  const chosen = (list) => JSON.stringify(list.map(({ id, on }) => [id, on]))
  if (chosen(read.skills) !== chosen(SKILLS)) problems.push(`skills are ${chosen(read.skills)}, not ${chosen(SKILLS)}`)
  if (problems.length) throw new Failed(problems.join('; '))
  return { about: read.about, skillsOn: read.skills.filter((one) => one.on).map((one) => one.id) }
}

/** Saves `about` with the skills and abilities as read, and reads it back. */
export async function saveAbout(ask, { groupId, botId, about = ABOUT_SAVED }) {
  const before = await readOwn(ask, { groupId, botId })
  await call(ask, 'groups.rights.save', {
    groupId, botId, opId: hex(16), expectedVersion: before.version, rolesVersion: before.rolesVersion,
    about, skills: before.skills.filter((one) => one.on).map((one) => one.id), abilities: before.abilities.map(({ abilityId, version, to }) => ({ abilityId, version, to })),
  })
  return { version: before.version, ...intact(await readOwn(ask, { groupId, botId }), about) }
}

/**
 * Sets who holds `abilityId` to `to`, as another device of the owner would: the about and the skills sent exactly as
 * read, so only that right changes. Gives the version it saved over.
 */
export async function setRight(ask, { groupId, botId, abilityId = 'answer', to }) {
  const before = await readOwn(ask, { groupId, botId })
  await call(ask, 'groups.rights.save', {
    groupId, botId, opId: hex(16), expectedVersion: before.version, rolesVersion: before.rolesVersion,
    about: before.about, skills: before.skills.filter((one) => one.on).map((one) => one.id),
    abilities: before.abilities.map(({ abilityId: id, version, to: was }) => ({ abilityId: id, version, to: id === abilityId ? to : was })),
  })
  return { version: before.version }
}
