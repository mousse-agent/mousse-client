// A message the person sends pops in at the end of the chat: its bubble grows and fades in from its corner while the chat
// glides up by the room it needs (the desktop's use-sent-pop.ts). Only the sending plays it, never a chat that opens with
// a message on its way, nor the computer's copy that takes the message's place.
import { useLayoutEffect, useRef, type RefObject } from 'react'
import { SENT_WAY, type Way } from '../lib/endGlide'
import { prefersReducedMotion } from '../lib/transitions'

/** A message on its way, by the id of its row, and when it was sent (ms). */
export interface SentRow { id: string; at: number }

/** Where a chat draws the person's messages: every bubble, and the one of a row. */
export interface SentBubbles { all: string; of(id: string): string }

export const THREAD_BUBBLES: SentBubbles = {
  all: '.m-tl-user__message',
  of: (id) => `:is([data-item-id="${CSS.escape(id)}"], [data-turn-key="${CSS.escape(id)}"] > .m-tl-user) .m-tl-user__message`,
}
export const BOT_BUBBLES: SentBubbles = {
  all: '.bot-you-content',
  of: (id) => `[data-message-id="${CSS.escape(id)}"] .bot-you-content`,
}

/** One drawn later than this after it was sent comes back from somewhere (the queue read again): it is not sent now. */
const JUST_SENT_MS = 2000
const CORNER = '100% 100%'

function pop(bubble: Element, at?: CSSNumberish): Animation[] {
  if (typeof bubble.animate !== 'function') return []
  const animations = [
    bubble.animate([{ transform: 'scale(0.86)', transformOrigin: CORNER }, { transform: 'none', transformOrigin: CORNER }], { duration: 240, easing: 'cubic-bezier(0.34, 1.5, 0.64, 1)' }),
    bubble.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 110, easing: 'ease-out' }),
  ]
  if (at !== undefined) for (const animation of animations) animation.currentTime = at
  return animations
}

/** Called before the effect that takes the view to its end. `sent`: the messages on their way; `glide`: `useFollowEnd`'s. */
export function useSentPop(chat: RefObject<HTMLElement>, sent: readonly SentRow[], bubbles: SentBubbles, glide: (way: Way) => void): void {
  const seen = useRef<Set<string>>()
  const playing = useRef<{ bubble: Element; others: WeakSet<Element>; animations: Animation[] }>()
  useLayoutEffect(() => {
    const before = seen.current
    const fresh = before && sent.filter(({ id, at }) => !before.has(id) && Date.now() - at < JUST_SENT_MS).at(-1)
    seen.current = new Set([...(before ?? []), ...sent.map(({ id }) => id)])
    const box = chat.current
    if (!box || prefersReducedMotion()) return
    const bubble = fresh && box.querySelector(bubbles.of(fresh.id))
    if (bubble) {
      playing.current = { bubble, others: new WeakSet([...box.querySelectorAll(bubbles.all)].filter((other) => other !== bubble)), animations: pop(bubble) }
      glide(SENT_WAY)
      return
    }
    // The computer's copy took its place on the way, as another element: it goes on from there.
    const now = playing.current
    if (!now || now.bubble.isConnected) return
    playing.current = undefined
    const at = now.animations[0]?.playState === 'running' ? now.animations[0].currentTime : null
    const copy = at === null ? undefined : [...box.querySelectorAll(bubbles.all)].filter((other) => !now.others.has(other)).at(-1)
    if (copy) playing.current = { ...now, bubble: copy, animations: pop(copy, at!) }
  })
}
