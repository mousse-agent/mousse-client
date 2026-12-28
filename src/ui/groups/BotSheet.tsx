import { Fragment, useEffect, useState, type ReactNode } from 'react'
import { ChevronRight } from '../components/icons'
import { Button, Field, Notice } from '../components/primitives'
import { Sheet } from '../components/Sheet'
import { joinNames } from './audience'
import { plain } from './ApprovalCards'
import type { HoldersOnly } from './permissionAnswers'
import type { AbilityRight, BotRights, ChannelInfo, GroupInfo, GroupRole, JoinableBot, RightAgreement, RightHolder } from './contract'
import { alike, asShown, CALENDARS, changeOf, formOf, holderWords, isEveryone, live, startOf, unfinished, type Form, type Whose } from './holders'
import { ReceiptsSheet } from './Receipts'
import { goesOut, settled, useChange, useRead, type Features } from './permissionCalls'
import { isRefusal } from './problems'
import { Switch } from './Roster'
import type { Directory } from './useGroups'

/** Fixed choices: Everyone, roles and people, or only the owner. Nothing here is suggested by a bot. */
function HolderSheet({ title, to, set, group, roles, whose, everyone = true, children, onClose }: {
  title: string; to: RightHolder[]; set(to: RightHolder[]): void; group: GroupInfo; roles: GroupRole[]; whose: Whose
  everyone?: boolean; children?: ReactNode; onClose(): void
}) {
  const same = (a: RightHolder, b: RightHolder) => JSON.stringify(a) === JSON.stringify(b)
  const chosen = to.filter(holder => holder.kind !== 'everyone')
  const toggle = (holder: RightHolder) => set(chosen.some(one => same(one, holder)) ? chosen.filter(one => !same(one, holder)) : [...chosen, holder])
  const has = (holder: RightHolder) => chosen.some(one => same(one, holder))
  const row = (holder: RightHolder, label: string, detail?: string) => (
    <Switch key={JSON.stringify(holder)} label={label} checked={has(holder)} toggle={() => toggle(holder)}>
      <span className="mg-name">{label}{detail && <small className="mg-plain">{detail}</small>}</span>
    </Switch>
  )
  /** Whoever gets it with the role, as far as it is known. */
  const holds = (role: GroupRole) => joinNames(role.memberIds.flatMap(id => group.members.find(m => m.memberId === id)?.name ?? [])) || 'Nobody yet'
  return (
    <Sheet open title={title} onClose={onClose} footer={<Button variant="primary" onClick={onClose}>Done</Button>}>
      <div className="mg-sheet mg-stack">
        <div className="mg-card">
          {everyone && <Switch label="Everyone in the Group" checked={isEveryone(to)} toggle={() => set(isEveryone(to) ? [] : [{ kind: 'everyone' }])} />}
          {!isEveryone(to) && <div className="mg-row"><span className="mg-name">{chosen.length ? `Now: ${holderWords(chosen, { group, roles }, whose)}` : holderWords([], { group, roles }, whose)}</span></div>}
        </div>
        {!isEveryone(to) && roles.length > 0 && <section aria-label="Roles"><h3>Roles</h3><div className="mg-card">{roles.map(role => row({ kind: 'role', roleId: role.roleId }, `@${role.name}`, holds(role)))}</div></section>}
        {!isEveryone(to) && <section aria-label="People"><h3>People</h3><div className="mg-card">{group.members.map(m => row({ kind: 'person', memberId: m.memberId }, m.name))}</div></section>}
        {children}
      </div>
    </Sheet>
  )
}

/**
 * What an ability covers, and through which tool. Choosing one gives it to nobody: that is chosen beside it. One that was
 * chosen and can't be used now stays in sight and stays off. It holds back nothing else.
 */
function Covers({ ability: { abilityId, name, scope = [], fields }, set }: { ability: AbilityRight; set(scope: NonNullable<AbilityRight['scope']>): void }) {
  const calendars = CALENDARS.has(abilityId)
  /** A yes to one exactly as it is shown now, also when it changed. */
  const allow = (id: string) => set(scope.map(one => (one.id === id ? { ...one, on: true, ...(one.tool ? { tool: { ...one.tool, changed: undefined } } : {}) } : one)))
  return (
    <>
      {scope.length > 0 && <section aria-label="What it covers"><h3>What it covers</h3><div className="mg-card">{scope.map(one => {
        const gone = calendars && !one.tool
        const from = one.tool && plain(one.tool.name + (one.tool.account ? ` (${one.tool.account})` : ''))
        const changed = one.on && one.tool?.changed
        const label = plain(one.name)
        const detail = gone ? (one.on ? 'Not available now, so it is off' : 'Not available now') : changed ? `${from}, changed since you allowed it` : from
        return (
          <Fragment key={one.id}>
            <Switch label={detail ? `${label} · ${detail}` : label} checked={one.on} disabled={gone && !one.on}
              toggle={() => (one.on ? set(scope.map(other => (other.id === one.id ? { ...other, on: false } : other))) : allow(one.id))}>
              <span className="mg-name">{label}{detail && <small className="mg-plain">{detail}</small>}</span>
            </Switch>
            {changed && <div className="mg-actions"><Button aria-label={`Allow ${label} again for ${name}`} onClick={() => allow(one.id)}>Allow again</Button></div>}
          </Fragment>
        )
      })}</div></section>}
      {calendars && <p>{scope.some(one => one.tool) ? 'Choosing a calendar gives it to nobody: who can use it is chosen above.' : 'Calendars are set up on the computer that runs the bot.'}</p>}
      {fields && <p>Gets {fields.input.join(', ')}. Gives back {fields.output.join(', ')}.</p>}
    </>
  )
}
const toolChanged = ({ scope }: AbilityRight) => !!scope?.some(one => one.tool?.changed)

/** What a bot helps with and who can use it: one line for each ability. Who may not change it only reads it. */
function RightsEditor({ rights, form, set, group, roles, disabled, whose, sees = 'holders' }: {
  /** `holders`: who holds each right, for whoever may change them. `own`: only what this person can use. `nothing`: that is not known. */
  sees?: 'holders' | 'own' | 'nothing'
  whose: Whose; rights: Pick<BotRights, 'personal' | 'canEdit' | 'groupOwner'> & HoldersOnly; form: Form; set(form: Form): void; group: GroupInfo; roles: GroupRole[]; disabled: boolean
}) {
  const [open, setOpen] = useState<string>()
  const { personal, canEdit } = rights
  const names = { group, roles }
  const officer = group.members.find(m => m.memberId === rights.groupOwner)
  const reads = officer && officer.memberId !== group.myMemberId ? `${officer.name}, as Group owner, will read the answers.` : ''
  const change = (id: string, next: Partial<AbilityRight>) => set({ ...form, abilities: form.abilities.map(one => (one.abilityId === id ? { ...one, ...next } : one)) })
  const words = (ability: AbilityRight) => (!ability.paused ? holderWords(ability.to, names, whose) : toolChanged(ability) ? 'Paused. Its tool changed.' : 'Paused until you save this.')
  const shown = open && form.abilities.find(one => one.abilityId === open)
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
        {canEdit ? <Field label="For the Group to read"><textarea className="m-input" rows={3} value={form.about} onChange={event => set({ ...form, about: event.target.value })} /></Field>
          : <p>{form.about || 'Nothing is written here yet.'}</p>}
        {canEdit && whose === 'mine' && <p>Its own instructions, memory and files stay with you.</p>}
        {canEdit && form.skills.length > 0 && <div className="mg-card mg-after">{form.skills.map(skill => (
          <Switch key={skill.id} label={skill.name} checked={skill.on} toggle={() => set({ ...form, skills: form.skills.map(one => (one.id === skill.id ? { ...one, on: !one.on } : one)) })} />
        ))}</div>}
      </section>}
      {sees !== 'holders' ? (
        <section aria-label="What you can use">
          <h3>What you can use</h3>
          <div className="mg-card">
            {form.abilities.length === 0 && <p>{sees === 'own' ? 'Nothing of this bot is open to you here.' : 'Can’t check what you can use right now.'}</p>}
            {form.abilities.map(ability => <div key={ability.abilityId} className="mg-row"><span className="mg-name">{ability.name}<small className="mg-plain">{ability.about}</small></span></div>)}
          </div>
        </section>
      ) : <section aria-label="Who can use it">
        <h3>Who can use it?</h3>
        <div className="mg-card">
          {form.abilities.map(ability => line(ability.abilityId, ability.name, words(ability), !isEveryone(ability.to) && ability.to.length ? reads : ''))}
        </div>
      </section>}
      {personal && whose === 'mine' && sees === 'holders' && form.privateAnswers && (
        <section aria-label="Private notes">
          <h3>Who may ask for an answer from my private notes?</h3>
          <div className="mg-card">{line('private', form.privateAnswers.length ? holderWords(form.privateAnswers, names, whose) : 'Nobody', 'You see and OK every such answer before it goes.')}</div>
        </section>
      )}
      {canEdit && shown && (
        <HolderSheet title={shown.name} to={shown.to} set={to => change(shown.abilityId, { to })} group={group} roles={roles} whose={whose} onClose={() => setOpen(undefined)}>
          <p>{shown.about}</p>
          {shown.paused && <Notice tone="info">{toolChanged(shown) ? 'A tool behind this has changed. It stays off until you allow it again.' : 'What this gives has changed. Nobody can use it until you save this.'}</Notice>}
          <Covers ability={shown} set={scope => change(shown.abilityId, { scope })} />
          {shown.kind === 'act' && shown.alone !== undefined && <div className="mg-card"><Switch label="Run without asking" checked={shown.alone} toggle={() => change(shown.abilityId, { alone: !shown.alone })} />
            <p>Only when nothing but the asker’s own words shaped it. Otherwise the asker sees the exact action first.</p></div>}
          {reads && <p>Where it isn’t Everyone, {reads}</p>}
        </HolderSheet>
      )}
      {canEdit && open === 'private' && form.privateAnswers && (
        <HolderSheet title="Answers from my private notes" to={form.privateAnswers} set={privateAnswers => set({ ...form, privateAnswers })} group={group} roles={roles} whose={whose} onClose={() => setOpen(undefined)}>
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
  directory: Directory; features: Features; group: GroupInfo; /** Undefined while they are not known. */ roles?: GroupRole[]; botId: string; onClose(): void
}) {
  const { groupId } = group
  const { request } = directory.session
  const bot = group.bots.find(one => one.botId === botId)
  const mine = bot?.ownerMemberId === group.myMemberId
  const read = useRead(directory, features.has('groups.rights.read') ? JSON.stringify([groupId, botId]) : undefined, () => request('groups.rights.read', { groupId, botId }), { keep: true, ready: settled(directory, groupId) })
  const told = read.value
  // Who holds a right is for whoever may change it: of a Group bot its Group's owner and admins, of a personal bot its
  // owner. Any other person is shown none of it, also when an answer from before says otherwise.
  const listed = directory.groups.find(one => one.groupId === groupId)
  const office = !!listed && !listed.unreachable && listed.role !== 'member'
  const barred = !!told?.canEdit && !(told.personal ? mine : office)
  const now: BotRights | undefined = told && barred ? { ...told, canEdit: false, skills: [], abilities: [], privateAnswers: undefined, agreements: [] } : told
  const canSave = !!now?.canEdit && features.has('groups.rights.save')
  // What is being changed, and the sheet as it was when that was begun.
  const [changing, setEdit] = useState<{ from: Form; form: Form }>()
  const { busy, trouble, held, lost, run, again } = useChange(request, `rights:${groupId}:${botId}`, () => goesOut(directory, groupId))
  const [receipts, setReceipts] = useState(false)
  // Whoever may no longer change it sees only what they are told now, and nothing of what they were changing. Nor does
  // it show without an answer that counts. While it only can't be asked, `now` is still there, and so is this.
  const edit = canSave ? changing : undefined
  const gone = (!now && !!read.failed && isRefusal(read.failed)) || (!!told && !told.canEdit) || (barred && directory.status === 'ready' && !listed?.unreachable)
  useEffect(() => { if (gone) setEdit(undefined) }, [gone])
  // Another sheet meanwhile is shown before saving. Any change in the Group makes a newer version, also one that leaves
  // this sheet as it was. A change with no answer may have been made: then what is new is its own.
  const stale = !held && !!edit && !!now && !alike(edit.from, now)
  // What was sent, and what somebody else overtook, show whole. Else it is what is there now, with what was changed.
  const form = now && (!edit ? formOf(now) : stale || held === 'save' ? edit.form : asShown(live(edit.form, now), group, roles, now))
  const missing = edit && form && !held && !stale ? unfinished(form, now) : undefined
  // Paused until the owner saves it, as it is or changed.
  const paused = canSave && !!now?.abilities.some(one => one.paused && !toolChanged(one))
  const saves = canSave && (!!edit || paused)
  async function save() {
    if (!form || !now) return
    const began = read.mark()
    if (!held) setEdit({ from: edit?.from ?? now, form })
    const answer = await run('save', 'groups.rights.save', { groupId, botId, expectedVersion: now.version, ...changeOf(form, now.personal) })
    if (answer) { read.accept(began, answer); setEdit(undefined) } else void read.again()
  }
  async function agree(agreement: RightAgreement, yes: boolean) {
    const began = read.mark()
    const answer = await run(`${agreement.agreementId}:${yes}`, 'groups.rights.agree', { groupId, botId, expectedVersion: now!.version, agreementId: agreement.agreementId, yes })
    if (answer) {
      read.accept(began, answer)
      // Only the answer is new: what is being changed goes on from there.
      setEdit(before => before && { ...before, from: answer })
    } else void read.again()
  }
  const agreements = features.has('groups.rights.agree') ? now?.agreements ?? [] : []
  // Not settled, and what it was made with is not in the sheet any more: closed and opened again, or read anew since.
  const open = !!lost && !(lost === 'save' ? saves : agreements.some(one => [true, false].some(yes => lost === `${one.agreementId}:${yes}`)))
  return (
    <Sheet open title={bot?.name ?? 'Bot'} onClose={onClose} dismissible={!busy}
      footer={saves ? <div className="mg-actions"><Button variant="primary" busy={busy} disabled={stale || !!missing || (!!held && held !== 'save')} onClick={() => void save()}>Save</Button>
        {edit && <Button disabled={busy || !!held} onClick={() => setEdit(undefined)}>{stale ? 'See the new version' : 'Undo changes'}</Button>}</div> : undefined}>
      <div className="mg-sheet mg-stack">
        {(trouble || stale) && <Notice>{stale ? 'Someone else changed this. Nothing was saved.' : trouble}</Notice>}
        {missing && <p role="status">{missing}</p>}
        {open && <Button busy={busy} onClick={() => void again().then(() => read.again())}>Try again</Button>}
        {!now && (read.failed ? <><Notice>Could not load what this bot can do.</Notice>{!open && <Button onClick={() => void read.again()}>Try again</Button>}</> : <p role="status">Loading…</p>)}
        {now && form && (
          <>
            <p>{!now.personal ? 'A bot of this Group.' : mine ? 'Your own bot. You read every conversation here that it is in.'
              : `${group.members.find(m => m.memberId === bot?.ownerMemberId)?.name ?? 'Somebody'}’s own bot. Its owner reads every conversation here that it is in.`}</p>
            {agreements.map(one => (
              <AgreementCard key={one.agreementId} agreement={one} bot={bot?.name ?? 'the bot'} group={group} roles={roles ?? []} busy={busy} held={held} answer={yes => void agree(one, yes)} />
            ))}
            <RightsEditor whose={!now.personal ? 'group' : mine ? 'mine' : 'theirs'} sees={now.canEdit ? 'holders' : barred ? 'nothing' : 'own'} rights={{ ...now, canEdit: canSave }} form={form}
              set={next => setEdit({ from: edit?.from ?? now, form: next })} group={group} roles={roles ?? []} disabled={busy || !!held || stale} />
            {features.has('groups.receipts.list') && <Button variant="ghost" onClick={() => setReceipts(true)}>What it did</Button>}
            {receipts && <ReceiptsSheet directory={directory} group={group} botId={botId} onClose={() => setReceipts(false)} />}
          </>
        )}
      </div>
    </Sheet>
  )
}

/** Adds one of this person's own bots: which, what for, who can use it, and where. New abilities start at Only me. */
export function AddBotSheet({ directory, offered, group, roles, channels, reread, done, onClose }: {
  directory: Directory; /** The Group offers it now. */ offered: boolean; group: GroupInfo; /** Undefined while they are not known. */ roles?: GroupRole[]
  channels: Pick<ChannelInfo, 'channelId' | 'name' | 'isGeneral'>[]
  /** Reads the Group and its roles again. */
  reread(): Promise<void>
  done(): void; onClose(): void
}) {
  const { groupId } = group
  const { request } = directory.session
  const read = useRead(directory, offered ? groupId : undefined, () => request('groups.personal.list', { groupId }), { keep: true, ready: settled(directory, groupId) })
  const [chosen, setChosen] = useState<JoinableBot>()
  const [changed, setChanged] = useState<Form>()
  const [channelId, setChannelId] = useState('')
  // From a press until all it depends on was read again.
  const [checking, setChecking] = useState(false)
  const { busy, trouble, held, lost, input, run, again } = useChange(request, `add:${groupId}`, () => goesOut(directory, groupId))
  const there = chosen && read.value?.bots.find(one => one.mousseBotId === chosen.mousseBotId)
  // One that was sent stays as it was sent. Else it may have gone, or be here already, from another computer.
  const bot = held ? chosen : there && !there.joined ? there : undefined
  const start = bot && read.value && startOf(read.value.template, bot.about)
  // Nobody and no role that is gone is carried along, nor one that can't be looked up.
  const form = start && (held ? changed ?? start : asShown(live(changed ?? start, start), group, roles ?? []))
  const missing = form && !held ? unfinished(form) : undefined
  const channel = channels.find(one => one.channelId === channelId)
  // A yes is to what is on screen, which is what there is now.
  const ready = !!form && !missing && !!channel && !checking && !read.loading && !read.failed && settled(directory, groupId)
  /** One yes, one try. Refused, it is used up: what there is now is read, and only another press sends it, as a new one. */
  async function add() {
    if (!held && (!ready || !form || !bot)) return
    setChecking(true)
    if (!held) setChanged(form)
    const made = held ? await again() : !!await run('add', 'groups.personal.add', { groupId, channelId, mousseBotId: bot!.mousseBotId, ...changeOf(form!, true) })
    if (made) return done()
    await Promise.all([reread(), read.again()])
    setChecking(false)
  }
  const back = () => { if (bot && !held) { setChosen(undefined); setChanged(undefined) } else onClose() }
  return (
    <Sheet open title={bot ? `Add ${bot.name}` : 'Add your bot'} onClose={onClose} onBack={back} dismissible={!busy}
      footer={bot ? <div className="mg-actions"><Button variant="primary" busy={busy} disabled={!offered || (!held && !ready)} onClick={() => void add()}>{lost ? 'Try again' : channel ? `Add to #${channel.name}` : 'Choose a channel'}</Button></div> : undefined}>
      <div className="mg-sheet mg-stack">
        {trouble && <Notice>{trouble}</Notice>}
        {missing && <p role="status">{missing}</p>}
        {held && !bot && <Button busy={busy} onClick={() => void add()}>Try again</Button>}
        {!read.value && (read.failed ? <><Notice>Could not load your bots.</Notice><Button onClick={() => void read.again()}>Try again</Button></> : <p role="status">Loading…</p>)}
        {read.value && !bot && (
          <>
            <p>It starts fresh here: none of its memory, instructions or files come along.</p>
            <div className="mg-card">
              {read.value.bots.length === 0 && <p>You have no bots of your own yet.</p>}
              {read.value.bots.map(one => {
                // Sent, with no answer: nobody knows yet whether it is here, whatever this list says.
                const open = !!held && input?.mousseBotId === one.mousseBotId
                return (
                  <button key={one.mousseBotId} type="button" className="mg-row" disabled={one.joined || !!held}
                    onClick={() => { setChosen(one); setChanged(undefined) }}>
                    <span className="mg-name">{one.name}<small className="mg-plain">{open ? 'Not confirmed yet' : one.joined ? 'Already here' : one.about}</small></span>{!one.joined && <ChevronRight size={18} aria-hidden />}
                  </button>
                )
              })}
            </div>
          </>
        )}
        {bot && read.value && form && (
          <>
            <RightsEditor whose="mine" rights={{ ...read.value.template, personal: true, canEdit: true }} form={form} set={setChanged} group={group} roles={roles ?? []} disabled={busy || !!held} />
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
