// Small helpers that every set of joint steps uses.
import { fill, WORDS } from './words.mjs'

export class StepFailed extends Error {}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export async function until(what, ms, check, every) {
  const end = Date.now() + ms
  for (;;) {
    const found = await check()
    if (found !== undefined && found !== false) return found
    if (Date.now() >= end) throw new StepFailed(`${what}: not within ${Math.round(ms / 1000)} s`)
    await sleep(every)
  }
}

/** `short` and `long` waits, how long a count must hold (`settle`), and how often to look, in ms. */
export const timing = (world) => ({ short: 30_000, long: 90_000, settle: 5000, every: 500, ...world.timing })

/** The last enabled node named so, or for which `test(name)` holds. */
export const shown = (screen, test) => screen.findLast((node) => node.enabled && (typeof test === 'string' ? node.name === test : test(node.name)))

/** The fault proxy between the phone and the computer (`computer`, the default) or the Spaces server (`server`). */
export function linkOf(world, via = 'computer') {
  const link = via === 'computer' ? (world.links?.computer ?? world.link) : world.links?.[via]
  if (!link) throw new StepFailed(`no fault proxy between the phone and the ${via}`)
  return link
}

/** Every fault proxy of the world, once each. */
export const allLinks = (world) => [...new Set([world.link, ...Object.values(world.links ?? {})].filter(Boolean))]

/** A WORDS entry, filled in for this world. */
export const say = (world, key) => fill(WORDS[key], { bot: world.place.bot, computer: world.computer?.name ?? '', owner: world.place.owner ?? '' })

/** The truth of a scenario: read from the server, the bot's computer, or another member's own device. */
export const TRUTH = new Set(['server.bots', 'server.private', 'server.requests', 'computer.runs', 'people.private', 'people.requests'])
