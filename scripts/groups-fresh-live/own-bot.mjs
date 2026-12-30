// A personal bot of the asking member, past the old caps (mousse-client#539, mousse-spaces#155), through any `ask(op,
// input)`: the server job's native client over its pipe, or the phone's own client through the app's plugin. Made-up
// data only: a bot named "Pantry Helper" with numbered skills and text of one repeated letter.
import { randomBytes } from 'node:crypto'
import { Failed } from './spaces.mjs'

export const ABILITIES = ['approvals-uncapped', 'bot-text-uncapped']
export const ABOUT_LONG = 3000
export const SKILLS = 300
export const longAbout = (letter = 'p') => letter.repeat(ABOUT_LONG)
export const skillIds = () => Array.from({ length: SKILLS }, (_, n) => `skill-${n + 1}`)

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
 * Adds a personal bot of the asking member to `channelId`: its 300 skills chosen (on, or off for a save to turn on), a
 * short about, and no grants (so `answer` starts at Only me). Gives its botId and the snapshot it was added from.
 */
export async function addOwnBot(ask, { groupId, channelId, name = 'Pantry Helper', skillsOn = false }) {
  const snapshot = await call(ask, 'groups.personal.list', { groupId })
  if (typeof snapshot?.snapshotId !== 'string' || typeof snapshot.owner !== 'string') throw new Failed(`groups.personal.list answered ${JSON.stringify(snapshot).slice(0, 300)}`)
  const add = {
    groupId, channelId, mousseBotId: `pantry-${hex(8)}`, opId: hex(16), snapshotId: snapshot.snapshotId, rolesVersion: snapshot.rolesVersion,
    // The desktop's consent digest; nothing here checks it but its form.
    digest: hex(32),
    admission: { owner: snapshot.owner, name, about: 'Keeps the pantry list.', skills: skillIds().map((id, n) => ({ id, text: `Skill ${n + 1}`, on: skillsOn })), grants: [] },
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
  return { botId: answer.botId, owner: snapshot.owner, groupOwner: snapshot.groupOwner }
}

/** The sheet of `botId` as the client reads it, checked to be this member's own personal bot. */
export async function readOwn(ask, { groupId, botId }) {
  const read = await call(ask, 'groups.rights.read', { groupId, botId })
  if (read?.personal !== true || read.canEdit !== true || !Array.isArray(read.skills) || !Array.isArray(read.abilities)) throw new Failed(`groups.rights.read answered ${JSON.stringify({ ...read, about: read?.about?.length, skills: read?.skills?.length }).slice(0, 300)}`)
  return read
}

/** What was saved is there whole: the about letter for letter, and all 300 skills on. */
export function whole(read, about) {
  const on = read.skills.filter((one) => one.on).map((one) => one.id)
  const problems = []
  if (read.about !== about) problems.push(`about is ${read.about?.length} characters${read.about?.length === about.length ? ', with other text' : ''}, not ${about.length}`)
  if (on.length !== SKILLS || skillIds().some((id) => !on.includes(id))) problems.push(`${on.length} of ${read.skills.length} skills are on, not all ${SKILLS}`)
  if (problems.length) throw new Failed(problems.join('; '))
  return { about: read.about.length, skillsOn: on.length }
}

/** Saves a 3,000-character about with all 300 skills on, its abilities as read, and reads it back. */
export async function saveLong(ask, { groupId, botId }) {
  const before = await readOwn(ask, { groupId, botId })
  const about = longAbout()
  await call(ask, 'groups.rights.save', {
    groupId, botId, opId: hex(16), expectedVersion: before.version, rolesVersion: before.rolesVersion,
    about, skills: skillIds(), abilities: before.abilities.map(({ abilityId, version, to }) => ({ abilityId, version, to })),
  })
  return { version: before.version, ...whole(await readOwn(ask, { groupId, botId }), about) }
}
