// Changing the words of a message, in the box at the foot of its chat, and what is said over that box of a change that
// was not saved. The changes themselves are in `messageChanges.ts`.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Composer, type SendExtras, type SendResult } from '../components/Composer'
import { Pencil, X } from '../components/icons'
import { Button, IconButton, Notice } from '../components/primitives'
import type { useSpeechOffComputer } from '../hooks/connection'
import { groupKeyChat } from '../lib/keyHint'
import { useBackLayer } from '../state/backLayers'
import { editBox, picks, useBoxText } from './boxDrafts'
import { messageText, type ChannelMessage } from './contract'
import type { GroupEdit } from './groupChanges'
import { filesOf } from './groupFiles'
import { draftNames, namesOf, useBoxNames } from './groupMentions'
import { namesIn } from './groupNames'
import { channelOf } from './groupUploads'
import { groupLine } from './groupWords'
import { endEdit, lostWords, saveEdit, sawWords, type Editing, type Place } from './messageChanges'

/** A press this soon after other words came was not meant for them. */
const TOO_SOON_MS = 700

/**
 * The words of a message in the box at the foot of the chat, in place of a new message. `message`: as it stands now,
 * when it is among those read. Back, or the cross, leaves it as it was.
 */
export function MessageEditor({ place, editing: { message: first, newer }, message = first, said, expired, longBody, ready, speech, speechComputer }: {
  place: Place
  editing: Editing
  message?: ChannelMessage
  /** The messages over the box. */
  said: readonly ChannelMessage[]
  /** It is no longer kept. */
  expired: boolean
  longBody?(): boolean
  /** The person asked for it now, so the keyboard comes. */
  ready: boolean
  speech: ReturnType<typeof useSpeechOffComputer>
  speechComputer?: string | null
}) {
  const { box, group, channel } = place, slot = channelOf(box), { messageId } = first
  // It takes the keyboard over from the box it stands in for.
  const [writes] = useState(() => ready || !!document.activeElement?.closest('.mg-chat__dock'))
  const typed = useBoxText(slot, editBox(slot, messageId), writes ? '' : undefined), { text } = typed
  const cancel = () => endEdit(box)
  const keyHint = useMemo(() => ({ chat: groupKeyChat(box), shared: true }), [box])
  useBackLayer(true, cancel)
  const { version, waits, removed } = message, gone = expired ? 'expired' : removed && 'removed'
  // One's own change that is on its way has no words of its server's yet.
  useEffect(() => { if (!waits && !gone) sawWords(box, message) }, [box, version, waits, gone])
  useEffect(() => { if (gone) lostWords(place, gone) }, [gone])
  const long = longBody?.() === true, files = filesOf(message).length
  const tooLong = !messageText(text, long) && /\P{White_Space}/u.test(text) && !/\p{Cs}/u.test(text)
  const [, repicked] = useState(0)
  const names = useBoxNames(group, channel, 'people', said)
  const named = draftNames(text, picks.get(editBox(slot, messageId)), group), before = namesIn(message)
  function save(words: string, { mentions = [] }: SendExtras): SendResult {
    if ((newer !== undefined && Date.now() - newer < TOO_SOON_MS) || (!messageText(words, long) && (words || !files))) return false
    saveEdit(place, message, words, namesOf(mentions, group))
    return true
  }
  const added = (ids: string[]) => ids.some(id => !before.includes(id)), asks = added(named.mentions), tells = added(namesIn({ ...named, mentions: [] }))
  return (
    <>
      {(newer !== undefined || tooLong || asks || tells) && (
        <div className="mg-chat__notices">
          {newer !== undefined && <Notice tone="info">The message was changed meanwhile. Save puts your words in place of these.</Notice>}
          {tooLong && <Notice tone="error">Shorten your message to save it.</Notice>}
          {asks && <Notice tone="info">A bot does not answer an edited message. To ask it, write a new one.</Notice>}
          {tells && <Notice tone="info">Nobody is told about an edit. To tell them, write a new message.</Notice>}
        </div>
      )}
      <div className="mg-edit">
        <Pencil size={16} aria-hidden /><span>Edit message</span>
        <IconButton label="Cancel" onPointerDown={event => event.preventDefault()} onClick={cancel}><X size={18} /></IconButton>
      </div>
      <Composer
        key={typed.key}
        active={false}
        saves
        placeholder="Message"
        // Its files stay as they are, and with some the words may go.
        attach={{ count: files, tiles: null }}
        initialText={text}
        {...(typed.prefill ? { prefill: typed.prefill } : {})}
        onTextChange={typed.setText}
        speech={speech}
        {...(speechComputer ? { dictationComputer: speechComputer } : {})}
        onDictated={typed.dictated}
        names={names}
        botPicks={{ initial: picks.get(editBox(slot, messageId)), onChange: tokens => {
          picks.set(editBox(slot, messageId), tokens)
          repicked(n => n + 1)
        } }}
        onSend={(words, extras) => typed.sent(save(words, extras))}
        onStop={() => {}}
        keyHint={keyHint}
        oneRow
      />
    </>
  )
}

const LOST: Record<string, string> = { removed: 'The message you were changing was removed.', expired: 'The message you were changing is no longer kept.' }
/** Over the box: words that were to change a message. `again`: they go on in the box, where the message still stands. */
export function LostEdit({ edit: { input, why = '' }, again, writeNew, discard }: { edit: GroupEdit; again?(): void; writeNew(): void; discard(): void }) {
  return (
    <div className="mg-private-card" role="alert">
      <p>{(!again && LOST[why]) || 'Your change to a message was not saved.'}</p>
      {input.text && <blockquote dir="auto">{groupLine(input.text)}</blockquote>}
      <div className="mg-actions">
        {again ? <Button variant="primary" onClick={again}>Edit again</Button> : input.text && <Button variant="primary" onClick={writeNew}>Write it again</Button>}
        <Button variant="ghost" onClick={discard}>Discard</Button>
      </div>
    </div>
  )
}

/** The keyboard stays as the box for a new message comes back in its place. */
export function useKeyboardBack(changing: boolean) {
  const dock = useRef<HTMLDivElement>(null), was = useRef(changing)
  useLayoutEffect(() => {
    if (was.current && !changing && document.documentElement.dataset.keyboard === 'open') dock.current?.querySelector('textarea')?.focus({ preventScroll: true })
    was.current = changing
  }, [changing])
  return dock
}
