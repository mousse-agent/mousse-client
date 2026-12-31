// Groups as their server holds them, as far as people's pictures go: one for each person, and a revision that grows with
// every change. Several phones can use it at once.
import { sha256 } from '../../src/net/crypto'
import type { GroupInfo, GroupSummary, Session } from '../../src/ui/groups/contract'
import type { MainPicture, MousseIdPicture } from '../../src/ui/groups/mousseIdPicture'

type Row = { memberId: string; name: string; role: 'owner' | 'member'; picture?: string; follows?: string }
type Kept = { groupId: string; name: string; revision: number; members: Row[]; old?: boolean }
export const nameOf = (data: string) => Array.from(sha256(new TextEncoder().encode(data)), byte => byte.toString(16).padStart(2, '0')).join('')
export const url = (data: string) => 'data:image/webp;base64,' + data
/** Lets everything that waits go on. */
export const turn = async () => { for (let i = 0; i < 40; i++) await Promise.resolve() }

export class PictureWorld {
  readonly files = new Map<string, string>()
  readonly groups = new Map<string, Kept>()
  /** What each call does before its answer: throws, waits or changes something. */
  before: ((method: string, input: Record<string, unknown>, me: string) => unknown) | undefined
  readonly calls: { me: string; method: string; input: Record<string, unknown> }[] = []

  add(groupId: string, people: string[], old = false) {
    this.groups.set(groupId, { groupId, name: groupId, revision: 1, old, members: people.map((name, at) => ({ memberId: name.toLowerCase(), name, role: at ? 'member' : 'owner' })) })
    return this
  }
  row(groupId: string, memberId: string) { return this.groups.get(groupId)!.members.find(member => member.memberId === memberId)! }
  /** As this person did it, on whichever of their devices. */
  put(groupId: string, memberId: string, data: string | null, follows?: string) {
    const row = this.row(groupId, memberId)
    delete row.picture
    delete row.follows
    if (data !== null) {
      this.files.set(nameOf(data), data)
      Object.assign(row, { picture: nameOf(data), ...(follows ? { follows } : {}) })
    }
    this.groups.get(groupId)!.revision++
    return this
  }
  /** The data of the picture somebody has. */
  has(groupId: string, memberId: string) { const { picture } = this.row(groupId, memberId); return picture && this.files.get(picture) }

  info(groupId: string, me: string): GroupInfo {
    const { name, revision, members } = this.groups.get(groupId)!
    return {
      groupId, name, revision: String(revision), myMemberId: me, role: this.row(groupId, me).role, membersCanAddChannels: false, membersCanInvite: false, channels: [], retentionDays: 0, bots: [],
      members: members.map(({ follows, ...row }) => ({ ...row, ...(follows && row.memberId === me ? { follows } : {}) })),
    }
  }
  list(me: string): GroupSummary[] { return [...this.groups.keys()].map(groupId => this.info(groupId, me)) }

  async ask(me: string, method: string, input: Record<string, unknown>): Promise<unknown> {
    this.calls.push({ me, method, input })
    await this.before?.(method, input, me)
    const group = this.groups.get(input.groupId as string)
    if (!group) throw { code: 'access_denied' }
    if (method === 'groups.info') return this.info(group.groupId, me)
    if (method === 'groups.features') return { methods: group.old ? [] : ['groups.picture.set'] }
    if (group.old) throw { code: 'unsupported' }
    if (method === 'groups.picture.read') {
      const { memberId, picture } = input as { memberId: string; picture: string }
      if (this.row(group.groupId, memberId)?.picture !== picture) throw { code: 'gone' }
      return { groupId: group.groupId, memberId, picture, data: this.files.get(picture) }
    }
    if (method === 'groups.picture.set') {
      const { expectedRevision, picture } = input as { expectedRevision: string; picture: { data: string; follows?: string } | null }
      if (expectedRevision !== String(group.revision)) throw { code: 'stale_revision' }
      this.put(group.groupId, me, picture?.data ?? null, picture?.follows)
      return { revision: String(group.revision), picture: picture && nameOf(picture.data) }
    }
    throw { code: 'unknown' }
  }
  asked(method: string, me?: string) { return this.calls.filter(call => call.method === method && (!me || call.me === me)).map(call => call.input) }

  session(me: string, mousseId?: MousseIdPicture, sessionId = 's1'): Session {
    return { profileId: 'p-' + me, sessionId, writable: false, request: ((method: string, input: Record<string, unknown>) => this.ask(me, method, input)) as Session['request'], ...(mousseId ? { mousseId } : {}) }
  }
}

/** A Mousse ID, whose picture can change at any time. */
export class MadeUpId implements MousseIdPicture {
  offline = false
  asked = 0
  constructor(readonly mark: string, public data?: string) {}
  async now(): Promise<MainPicture> {
    this.asked++
    if (this.offline) throw { code: 'unreachable' }
    return { mark: this.mark, ...(this.data === undefined ? {} : { picture: nameOf(this.data), url: this.data }) }
  }
  async bytes({ url }: MainPicture) {
    if (this.offline) throw { code: 'unreachable' }
    return url!
  }
}
