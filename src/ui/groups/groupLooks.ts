import { BOT_ACCESSORIES, BOT_COLOURS, normalizeBotLook, type KnownBotLook } from '../bots/look'

/** A Group bot's shared look: `v1|colour|accessory|kind|eyes|eyeColour` (the desktop's `wireBotLook`). */
const WIRE_LOOK = /^v1(?:\|[a-z0-9_]{1,16}){5}$/

/** The look a Group directory shares for a bot, or undefined when it has none or it is malformed (desktop `parseWireBotLook`). */
export function parseWireBotLook(raw: unknown): KnownBotLook | undefined {
  if (typeof raw !== 'string' || raw.length > 64 || !WIRE_LOOK.test(raw)) return undefined
  const [, colour, accessory, kind, eyes, eyeColour] = raw.split('|')
  return normalizeBotLook({ colour: colour!, accessory: accessory!, kind, eyes, eyeColour })
}

/**
 * The face of a Group's bot that was given none, from its ID (32 hex digits): a mouse in the colour that the first byte
 * picks of the first 8, wearing what the second byte picks of the first 12 accessories, each by the remainder. Every
 * device works it out for itself, as the desktop does (mousse/src/shared/groupBotFace.ts), so this rule and the order of
 * both lists never change.
 */
export function faceFromBotId(botId: string): KnownBotLook {
  const byte = (at: number) => parseInt(botId.slice(at * 2, at * 2 + 2), 16) || 0
  return { colour: BOT_COLOURS[byte(0) % 8]!, accessory: BOT_ACCESSORIES[byte(1) % 12]! }
}

/** How a Group's bot looks, wherever it is drawn. */
export const groupBotLook = ({ botId, look }: { botId: string; look?: string }): KnownBotLook => parseWireBotLook(look) ?? faceFromBotId(botId)
