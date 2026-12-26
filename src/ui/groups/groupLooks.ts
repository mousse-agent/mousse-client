import { normalizeBotLook, type KnownBotLook } from '../bots/look'

/** A Group bot's shared look: `v1|colour|accessory|kind|eyes|eyeColour` (the desktop's `wireBotLook`). */
const WIRE_LOOK = /^v1(?:\|[a-z0-9_]{1,16}){5}$/

/** The look a Group directory shares for a bot, or undefined when it has none or it is malformed (desktop `parseWireBotLook`). */
export function parseWireBotLook(raw: unknown): KnownBotLook | undefined {
  if (typeof raw !== 'string' || raw.length > 64 || !WIRE_LOOK.test(raw)) return undefined
  const [, colour, accessory, kind, eyes, eyeColour] = raw.split('|')
  return normalizeBotLook({ colour: colour!, accessory: accessory!, kind, eyes, eyeColour })
}
