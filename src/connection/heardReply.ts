/**
 * What the person did not hear of a reply read aloud in voice chat, as the computer takes it just before their next
 * words (`threads.noteHeard`, `bots.chat.heard`): the agent is told with its next turn. One part is one stretch that was
 * not heard; its texts are sentences as the chat shows them. The format is mousse/src/shared/heardReply.ts, and a
 * computer refuses any other.
 */
export interface HeardPart {
  /** The last sentence heard whole before the stretch; absent when nothing was. */
  heard?: string
  /** The sentence the voice stopped in the middle of. */
  cut?: string
  /** The sentences not heard at all, from their start; clipped when long. */
  missed?: string
  /** The reply was still being written: nothing written after this is read aloud either. */
  more?: true
}

/** Parts one note holds; the latest are kept. */
export const HEARD_PARTS_MAX = 4
/** Characters of each text of a part. */
export const HEARD_TEXT_MAX = 400

/** `text` on one line, cut to `HEARD_TEXT_MAX`. */
export function heardText(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length <= HEARD_TEXT_MAX ? line : `${line.slice(0, HEARD_TEXT_MAX - 1).trimEnd()}…`
}
