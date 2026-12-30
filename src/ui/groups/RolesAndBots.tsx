import { useEffect, useState } from 'react'
import { diag } from './diag'
import { ChevronRight } from '../components/icons'
import { Button, Notice } from '../components/primitives'
import { AddYourBot, BotSheet } from './BotSheet'
import type { GroupInfo } from './contract'
import { askedComputer, signInOf, useOwnerComputers } from './ownerAdds'
import { settled, useFeatures, useRead } from './permissionCalls'
import { Roles } from './Roles'
import { Portrait } from './Roster'
import type { Directory } from './useGroups'

/** Roles, and one sheet for each bot, in Group info. Only the parts this Group has. */
export function RolesAndBots({ directory, group, first }: { directory: Directory; group: GroupInfo; first?: string }) {
  const { groupId } = group
  const features = useFeatures(directory, groupId, true)
  const read = useRead(directory, features.has('groups.roles.list') ? groupId : undefined, () => directory.session.request('groups.roles.list', { groupId }), { keep: true, ready: settled(directory, groupId), label: 'roles' })
  const offersRoles = features.has('groups.roles.list'), isSettled = settled(directory, groupId)
  useEffect(() => { diag('roles-view', 'featuresKnown', features.known, 'offersRoles', offersRoles, 'settled', isSettled, 'loading', read.loading, 'failed', read.failed ?? '-', 'hasValue', !!read.value) },
    [features.known, offersRoles, isSettled, read.loading, read.failed, !!read.value])
  const [botId, setBotId] = useState(first)
  const [adding, setAdding] = useState(() => !!askedComputer(signInOf(directory.session), { groupId, memberId: group.myMemberId }))
  const roles = read.value
  // One's own bot is added by the computer it is on, never by this phone's own client.
  const computers = useOwnerComputers()
  const canAdd = features.has('groups.roles.list') && computers.some(one => one.link)
  const sheets = features.has('groups.rights.read')
  const bots = group.bots.filter(bot => !bot.inactive && bot.active !== false)
  return (
    <>
      {read.failed && !roles && <><Notice>Could not load the roles.</Notice><Button onClick={() => void read.again()}>Try again</Button></>}
      {roles && <Roles directory={directory} group={group} mark={read.mark} accept={read.accept} again={() => void read.again()}
        roles={{ ...roles, canEdit: roles.canEdit && features.has('groups.roles.save') && features.has('groups.roles.remove') }} />}
      {(sheets && bots.length > 0 || canAdd) && (
        <section aria-label="What bots can do">
          <h3>What bots can do</h3>
          {sheets && bots.length > 0 && <div className="mg-card">{bots.map(bot => (
            <button key={bot.botId} type="button" className="mg-row" onClick={() => setBotId(bot.botId)}>
              <Portrait name={bot.name} /><span className="mg-name">{bot.name}<small className="mg-plain">{group.members.find(m => m.memberId === bot.ownerMemberId)?.name}</small></span><ChevronRight size={18} aria-hidden />
            </button>
          ))}</div>}
          {canAdd && <div className="mg-actions mg-after"><Button onClick={() => setAdding(true)}>Add your bot</Button></div>}
        </section>
      )}
      {/* What was being changed stays in an open sheet while it is asked anew what works here. It shows nothing meanwhile. */}
      {botId && (sheets || !features.known) && <BotSheet directory={directory} features={features} group={group} roles={read} botId={botId} onClose={() => setBotId(undefined)} />}
      {adding && <AddYourBot directory={directory} computers={computers} offered={features.has('groups.roles.list')} group={group} roles={read} channels={group.channels} onClose={() => setAdding(false)}
        done={() => { setAdding(false); if (directory.reread) directory.reread(); else directory.refresh() }} />}
    </>
  )
}
