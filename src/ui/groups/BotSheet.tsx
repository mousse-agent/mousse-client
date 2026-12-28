import { useEffect, useState, type ReactNode } from 'react'
import { ChevronRight } from '../components/icons'
import { Button, Field, Notice } from '../components/primitives'
import { Sheet } from '../components/Sheet'
import type { HoldersOnly } from './permissionAnswers'
import type { AbilityRight, BotRights, BotRightsChange, ChannelInfo, GroupInfo, GroupRole, JoinableBot, RightAgreement, RightHolder } from './contract'
import { holderWords, isEveryone, type Whose } from './holders'
import { ReceiptsSheet } from './Receipts'
import { goesOut, settled, useChange, useRead, type Features } from './permissionCalls'
import { isRefusal } from './problems'
import { Switch } from './Roster'
import type { Directory } from './useGroups'

const UNSET = 'Not set here. The bot’s own computer decides.'

type Draft = Omit<BotRightsChange, 'groupId' | 'botId'>
type Shown = Omit<BotRights, 'botId' | 'version'> & HoldersOnly
const draftOf = (rights: Shown): Draft => ({
  about: rights.about, skills: rights.skills.filter(skill => skill.on).map(skill => skill.id),
  abilities: rights.abilities.map(({ abilityId, version, to, scope, alone }) => ({ abilityId, version, to, ...(scope ? { scope: scope.filter(one => one.on).map(one => one.id) } : {}), ...(alone === undefined ? {} : { alone }) })),
  ...(rights.privateAnswers ? { privateAnswers: rights.privateAnswers } : {}),
})

/** Fixed choices: Everyone, roles and people, or only the owner. Nothing here is suggested by a bot. */
function HolderSheet({ title, to, set, group, roles, whose, none, everyone = true, children, onClose }: {
  /** What it says while nobody is chosen, where that is not nobody. */
  none?: string
  title: string; to: RightHolder[]; set(to: RightHolder[]): void; group: GroupInfo; roles: GroupRole[]; whose: Whose
  everyone?: boolean; children?: ReactNode; onClose(): void
}) {
  const same = (a: RightHolder, b: RightHolder) => JSON.stringify(a) === JSON.stringify(b)
  const chosen = to.filter(holder => holder.kind !== 'everyone')
  const toggle = (holder: RightHolder) => set(chosen.some(one => same(one, holder)) ? chosen.filter(one => !same(one, holder)) : [...chosen, holder])
  const has = (holder: RightHolder) => chosen.some(one => same(one, holder))
  const row = (holder: RightHolder, label: string) => <Switch key={JSON.stringify(holder)} label={label} checked={has(holder)} toggle={() => toggle(holder)} />
  return (
    <Sheet open title={title} onClose={onClose} footer={<Button variant="primary" onClick={onClose}>Done</Button>}>
      <div className="mg-sheet mg-stack">
        <div className="mg-card">
          {everyone && <Switch label="Everyone in the Group" checked={isEveryone(to)} toggle={() => set(isEveryone(to) ? [] : [{ kind: 'everyone' }])} />}
          {!isEveryone(to) && <div className="mg-row"><span className="mg-name">{chosen.length ? `Now: ${holderWords(chosen, { group, roles }, whose)}` : none ?? holderWords([], { group, roles }, whose)}</span></div>}
        </div>
        {!isEveryone(to) && roles.length > 0 && <section aria-label="Roles"><h3>Roles</h3><div className="mg-card">{roles.map(role => row({ kind: 'role', roleId: role.roleId }, `@${role.name}`))}</div></section>}
        {!isEveryone(to) && <section aria-label="People"><h3>People</h3><div className="mg-card">{group.members.map(m => row({ kind: 'person', memberId: m.memberId }, m.name))}</div></section>}
        {children}
      </div>
    </Sheet>
  )
}

/** What a bot helps with and who can use it: one line for each ability. Who may not change it only reads it. */
function RightsEditor({ rights, draft, set, group, roles, disabled, whose, seesHolders = true }: {
  /** Told who holds each right. Only who may change them is. */
  seesHolders?: boolean
  whose: Whose; rights: Shown; draft: Draft; set(draft: Draft): void; group: GroupInfo; roles: GroupRole[]; disabled: boolean
}) {
  const [open, setOpen] = useState<string>()
  const { personal, canEdit } = rights
  const names = { group, roles }
  const officer = group.members.find(m => m.memberId === rights.groupOwner)
  const reads = officer && officer.memberId !== group.myMemberId ? `${officer.name}, as Group owner, will read the answers.` : ''
  const abilityOf = (id: string) => draft.abilities.find(one => one.abilityId === id)!
  const change = (id: string, next: Partial<Draft['abilities'][number]>) => set({ ...draft, abilities: draft.abilities.map(one => (one.abilityId === id ? { ...one, ...next } : one)) })
  // Never saved: who may ask is on the bot's own computer, and the Group can't say it. That is not nobody.
  const unset = rights.set === false
  const changed = (id: string) => JSON.stringify(abilityOf(id).to) !== JSON.stringify(rights.abilities.find(one => one.abilityId === id)!.to)
  const words = (ability: AbilityRight) => (ability.paused ? 'Paused. Its tool changed.' : unset && !changed(ability.abilityId) ? UNSET : holderWords(abilityOf(ability.abilityId).to, names, whose))
  const shown = open && rights.abilities.find(one => one.abilityId === open)
  const line = (key: string, label: string, detail: string, note?: string) => {
    const content = <span className="mg-name">{label}<small className="mg-plain">{detail}</small>{note && <small className="mg-plain">{note}</small>}</span>
    return canEdit
      ? <button key={key} type="button" className="mg-row" onClick={() => setOpen(key)}>{content}<ChevronRight size={18} aria-hidden /></button>
      : <div key={key} className="mg-row">{content}</div>
  }
  return (
    <fieldset className="mg-lock" disabled={disabled}>
      {!rights.holdersOnly && <section aria-label="What it can help with">
        <h3>What can it help with?</h3>
        {canEdit ? <Field label="For the Group to read"><textarea className="m-input" rows={3} value={draft.about} onChange={event => set({ ...draft, about: event.target.value })} /></Field>
          : <p>{rights.about || 'Nothing is written here yet.'}</p>}
        {canEdit && whose === 'mine' && <p>Its own instructions, memory and files stay with you.</p>}
        {canEdit && rights.skills.length > 0 && <div className="mg-card mg-after">{rights.skills.map(skill => (
          <Switch key={skill.id} label={skill.name} checked={draft.skills.includes(skill.id)} toggle={() => set({ ...draft, skills: draft.skills.includes(skill.id) ? draft.skills.filter(id => id !== skill.id) : [...draft.skills, skill.id] })} />
        ))}</div>}
      </section>}
      {!rights.canEdit && !seesHolders ? (
        <section aria-label="What you can use">
          <h3>What you can use</h3>
          <div className="mg-card">
            {rights.abilities.length === 0 && <p>Nothing of this bot is open to you here.</p>}
            {rights.abilities.map(ability => <div key={ability.abilityId} className="mg-row"><span className="mg-name">{ability.name}<small className="mg-plain">{unset ? UNSET : ability.about}</small></span></div>)}
          </div>
        </section>
      ) : <section aria-label="Who can use it">
        <h3>Who can use it?</h3>
        <div className="mg-card">
          {rights.abilities.map(ability => line(ability.abilityId, ability.name, words(ability), !isEveryone(abilityOf(ability.abilityId).to) && abilityOf(ability.abilityId).to.length ? reads : ''))}
        </div>
      </section>}
      {personal && whose === 'mine' && draft.privateAnswers && (
        <section aria-label="Private notes">
          <h3>Who may ask for an answer from my private notes?</h3>
          <div className="mg-card">{line('private', draft.privateAnswers.length ? holderWords(draft.privateAnswers, names, whose) : 'Nobody', 'You see and OK every such answer before it goes.')}</div>
        </section>
      )}
      {canEdit && shown && (
        <HolderSheet title={shown.name} none={unset && !changed(shown.abilityId) ? UNSET : undefined} to={abilityOf(shown.abilityId).to} set={to => change(shown.abilityId, { to })} group={group} roles={roles} whose={whose} onClose={() => setOpen(undefined)}>
          <p>{shown.about}</p>
          {shown.paused && <Notice tone="info">Its tool changed, so nobody can use it now. Look at who can use it, then save.</Notice>}
          {shown.scope && <section aria-label="What it covers"><h3>What it covers</h3><div className="mg-card">{shown.scope.map(one => {
            const on = abilityOf(shown.abilityId).scope ?? []
            return <Switch key={one.id} label={one.name} checked={on.includes(one.id)} toggle={() => change(shown.abilityId, { scope: on.includes(one.id) ? on.filter(id => id !== one.id) : [...on, one.id] })} />
          })}</div></section>}
          {shown.kind === 'act' && shown.alone !== undefined && <div className="mg-card"><Switch label="Run without asking" checked={!!abilityOf(shown.abilityId).alone} toggle={() => change(shown.abilityId, { alone: !abilityOf(shown.abilityId).alone })} />
            <p>Only when nothing but the asker’s own words shaped it. Otherwise the asker sees the exact action first.</p></div>}
          {reads && <p>Where it isn’t Everyone, {reads}</p>}
        </HolderSheet>
      )}
      {canEdit && open === 'private' && draft.privateAnswers && (
        <HolderSheet title="Answers from my private notes" to={draft.privateAnswers} set={privateAnswers => set({ ...draft, privateAnswers })} group={group} roles={roles} whose={whose} onClose={() => setOpen(undefined)}>
          <p>They can ask. Nothing goes out until you allow the exact words.</p>
        </HolderSheet>
      )}
    </fieldset>
  )
}

/** Somebody would come in through a role or an office. Until the owner says yes, they have nothing. */
export function AgreementCard({ agreement, bot, group, roles, busy, held, answer }: {
  agreement: RightAgreement; bot: string; group: Pick<GroupInfo, 'members'>; roles: readonly GroupRole[]; busy: boolean; held?: string; answer(yes: boolean): void
}) {
  const name = group.members.find(m => m.memberId === agreement.memberId)?.name ?? 'Somebody'
  const role = roles.find(one => one.roleId === agreement.roleId)?.name ?? 'a role'
  const key = (yes: boolean) => `${agreement.agreementId}:${yes}`
  return (
    <section className="mg-confirm" aria-label={`Agree to ${name}`}>
      <p>{agreement.kind === 'joined_role' ? `${name} joined ${role}. Let them use what ${role} can use with ${bot}?`
        : `${name} owns the Group now, and would read every answer ${bot} gives to some people only. Let ${bot} go on answering them?`}</p>
      <div className="mg-actions">
        <Button variant="primary" disabled={busy || (!!held && held !== key(true))} onClick={() => answer(true)}>Yes</Button>
        <Button disabled={busy || (!!held && held !== key(false))} onClick={() => answer(false)}>No</Button>
      </div>
    </section>
  )
}

export function BotSheet({ directory, features, group, roles, botId, onClose }: {
  directory: Directory; features: Features; group: GroupInfo; roles: GroupRole[]; botId: string; onClose(): void
}) {
  const { groupId } = group
  const { request } = directory.session
  const bot = group.bots.find(one => one.botId === botId)
  const read = useRead(directory, JSON.stringify([groupId, botId]), () => request('groups.rights.read', { groupId, botId }), { keep: true, ready: settled(directory, groupId) })
  const now = read.value
  // What is being changed, and the version it is changed from: that one shows whole until it is saved or let go.
  const [changing, setEdit] = useState<{ base: BotRights; draft: Draft }>()
  const { busy, trouble, held, lost, run, again } = useChange(request, `rights:${groupId}:${botId}`, () => goesOut(directory, groupId))
  const [receipts, setReceipts] = useState(false)
  // Whoever may no longer change it sees only what they are told now, and nothing of what they were changing. Nor does
  // it show without an answer that counts. While it only can't be asked, `now` is still there, and so is this.
  const edit = now?.canEdit ? changing : undefined
  const refused = !now && !!read.failed && isRefusal(read.failed)
  useEffect(() => { if (refused || (now && !now.canEdit)) setEdit(undefined) }, [now, refused])
  const rights = edit?.base ?? now
  // A change with no answer may have been made: then the newer version is its own.
  const stale = !held && !!edit && !!now && edit.base.version !== now.version
  const draft = edit?.draft ?? (rights && draftOf(rights))
  const canSave = !!rights?.canEdit && features.has('groups.rights.save')
  async function save() {
    if (!edit) return
    const began = read.mark()
    const answer = await run('save', 'groups.rights.save', { groupId, botId, expectedVersion: edit.base.version, ...edit.draft })
    if (answer) { read.accept(began, answer); setEdit(undefined) } else void read.again()
  }
  async function agree(agreement: RightAgreement, yes: boolean) {
    const began = read.mark()
    const answer = await run(`${agreement.agreementId}:${yes}`, 'groups.rights.agree', { groupId, botId, expectedVersion: now!.version, agreementId: agreement.agreementId, yes })
    if (answer) read.accept(began, answer)
    else void read.again()
  }
  const agreements = features.has('groups.rights.agree') ? now?.agreements ?? [] : []
  // Not settled, and what it was made with is not in the sheet any more: closed and opened again, or read anew since.
  const unfinished = !!lost && !(lost === 'save' ? canSave && edit : agreements.some(one => [true, false].some(yes => lost === `${one.agreementId}:${yes}`)))
  return (
    <Sheet open title={bot?.name ?? 'Bot'} onClose={onClose} dismissible={!busy}
      footer={canSave && edit ? <div className="mg-actions"><Button variant="primary" busy={busy} disabled={stale || (!!held && held !== 'save')} onClick={() => void save()}>Save</Button>
        <Button disabled={busy || !!held} onClick={() => setEdit(undefined)}>{stale ? 'See the new version' : 'Undo changes'}</Button></div> : undefined}>
      <div className="mg-sheet mg-stack">
        {(trouble || stale) && <Notice>{stale ? 'Someone else changed this. Nothing was saved.' : trouble}</Notice>}
        {unfinished && <Button busy={busy} onClick={() => void again().then(() => read.again())}>Try again</Button>}
        {!rights && (read.failed ? <><Notice>Could not load what this bot can do.</Notice>{!unfinished && <Button onClick={() => void read.again()}>Try again</Button>}</> : <p role="status">Loading…</p>)}
        {rights && draft && (
          <>
            <p>{!rights.personal ? 'A bot of this Group.' : bot?.ownerMemberId === group.myMemberId ? 'Your own bot. You read every conversation here that it is in.'
              : `${group.members.find(m => m.memberId === bot?.ownerMemberId)?.name ?? 'Somebody'}’s own bot. Its owner reads every conversation here that it is in.`}</p>
            {agreements.map(one => (
              <AgreementCard key={one.agreementId} agreement={one} bot={bot?.name ?? 'the bot'} group={group} roles={roles} busy={busy} held={held} answer={yes => void agree(one, yes)} />
            ))}
            <RightsEditor whose={!rights.personal ? 'group' : bot?.ownerMemberId === group.myMemberId ? 'mine' : 'theirs'} seesHolders={rights.canEdit} rights={{ ...rights, canEdit: canSave }} draft={draft} set={next => setEdit({ base: rights, draft: next })} group={group} roles={roles} disabled={busy || !!held || stale} />
            {features.has('groups.receipts.list') && <Button variant="ghost" onClick={() => setReceipts(true)}>What it did</Button>}
            {receipts && <ReceiptsSheet directory={directory} group={group} botId={botId} onClose={() => setReceipts(false)} />}
          </>
        )}
      </div>
    </Sheet>
  )
}

/** Adds one of this person's own bots: which, what for, who can use it, and where. New abilities start at Only me. */
export function AddBotSheet({ directory, group, roles, channels, done, onClose }: {
  directory: Directory; group: GroupInfo; roles: GroupRole[]; channels: Pick<ChannelInfo, 'channelId' | 'name' | 'isGeneral'>[]; done(): void; onClose(): void
}) {
  const { groupId } = group
  const { request } = directory.session
  const read = useRead(directory, groupId, () => request('groups.personal.list', { groupId }), { keep: true, ready: settled(directory, groupId) })
  const [bot, setBot] = useState<JoinableBot>()
  const [draft, setDraft] = useState<Draft>()
  const [channelId, setChannelId] = useState('')
  const { busy, trouble, held, run, again } = useChange(request, `add:${groupId}`, () => goesOut(directory, groupId))
  const template = read.value?.template
  const channel = channels.find(one => one.channelId === channelId)
  async function add() {
    if (!bot || !draft || !channel) return
    if (await run('add', 'groups.personal.add', { groupId, channelId, mousseBotId: bot.mousseBotId, ...draft })) done()
  }
  const back = () => { if (bot && !held) { setBot(undefined); setDraft(undefined) } else onClose() }
  return (
    <Sheet open title={bot ? `Add ${bot.name}` : 'Add your bot'} onClose={onClose} onBack={back} dismissible={!busy}
      footer={bot && draft ? <div className="mg-actions"><Button variant="primary" busy={busy} disabled={!channel} onClick={() => void add()}>{channel ? `Add to #${channel.name}` : 'Choose a channel'}</Button></div> : undefined}>
      <div className="mg-sheet mg-stack">
        {trouble && <Notice>{trouble}</Notice>}
        {held && !bot && <Button busy={busy} onClick={() => void again().then(made => { if (made) done() })}>Try again</Button>}
        {!read.value && (read.failed ? <><Notice>Could not load your bots.</Notice><Button onClick={() => void read.again()}>Try again</Button></> : <p role="status">Loading…</p>)}
        {read.value && !bot && (
          <>
            <p>It starts fresh here: none of its memory, instructions or files come along.</p>
            <div className="mg-card">
              {read.value.bots.length === 0 && <p>You have no bots of your own yet.</p>}
              {read.value.bots.map(one => (
                <button key={one.mousseBotId} type="button" className="mg-row" disabled={one.joined || !!held}
                  onClick={() => { setBot(one); setDraft({ ...draftOf(template!), about: one.about }) }}>
                  <span className="mg-name">{one.name}<small className="mg-plain">{one.joined ? 'Already here' : one.about}</small></span>{!one.joined && <ChevronRight size={18} aria-hidden />}
                </button>
              ))}
            </div>
          </>
        )}
        {bot && draft && template && (
          <>
            <RightsEditor whose="mine" rights={{ ...template, personal: true, canEdit: true }} draft={draft} set={setDraft} group={group} roles={roles} disabled={busy || !!held} />
            <section aria-label="Where">
              <h3>Where?</h3>
              <div className="mg-card">{channels.map(one => <Switch key={one.channelId} label={`#${one.name}`} disabled={busy || !!held} checked={one.channelId === channelId} toggle={() => setChannelId(one.channelId === channelId ? '' : one.channelId)} />)}</div>
              <p>You will read every conversation in the Group that {bot.name} is in.</p>
            </section>
          </>
        )}
      </div>
    </Sheet>
  )
}
