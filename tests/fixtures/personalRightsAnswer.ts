import type { BotRights } from '../../src/ui/groups/contract'

/**
 * One's own personal bot's rights as the phone's own client answers `groups.rights.read` for them: field for field
 * what mousse-spaces `crates/mousse-spaces-client/src/groups/personal_rights.rs` `project` makes, with the
 * `rolesVersion` that `personal_io.rs` `owner_read` adds. No names or descriptions: those are the computer's own.
 * A calendar's tool is a pin beside what it covers, and `alone` is there only when true.
 */
export function projected(rights: BotRights, rolesVersion = 3): Record<string, unknown> {
  const { groupId, botId, version, about, skills, abilities, privateAnswers, groupOwner, canEdit } = rights
  return {
    groupId, botId, version, personal: true, set: true, about,
    skills: skills.map(({ id, on }) => ({ id, on })),
    abilities: abilities.map(({ abilityId, kind, version, to, scope, alone }) => ({
      abilityId, kind, version, to,
      ...(scope?.length ? { scope: scope.map(({ id, on }) => ({ id, on })) } : {}),
      ...(scope?.some(one => one.tool) ? { tools: scope.flatMap(one => (one.tool ? [{ id: one.id, digest: one.tool.digest }] : [])) } : {}),
      ...(alone ? { alone: true } : {}),
    })),
    groupOwner, agreements: [], canEdit,
    ...(privateAnswers ? { privateAnswers } : {}),
    rolesVersion,
  }
}
