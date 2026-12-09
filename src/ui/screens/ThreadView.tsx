import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ComputerSession } from '../../connection/types'
import type { BackgroundJob } from '../../connection/backgroundWork'
import { useThread } from '../hooks/useThread'
import { useThreadQueue } from '../hooks/useThreadQueue'
import { useFollowEnd } from '../hooks/useFollowEnd'
import { keepInPlace } from '../lib/keepInPlace'
import { JumpToLatest, Timeline } from '../timeline/Timeline'
import { ThreadPicturesProvider } from '../timeline/ReplyImages'
import { planApprovalText } from '../timeline/context'
import { ThreadComposer } from '../components/ThreadComposer'
import { ThreadTitleBar, type ThreadHeader, type ThreadLiveState } from '../components/ThreadTitleBar'
import { useThreadSettings } from '../hooks/useThreadSettings'
import { useIsWide } from '../hooks/useMediaQuery'
import { QueuedMessages } from '../components/QueuedMessages'
import { ThreadWelcome } from '../components/ThreadWelcome'
import { Button, Notice, Spinner } from '../components/primitives'
import { ReadAloudBar, SpeechProvider } from '../speech/readAloud'
import { DismissibleNotice } from '../components/DismissibleNotice'
import { ShowQuotedContext } from '../components/SentQuotes'
import { QUOTE_SOURCE_ATTRIBUTE, SelectionActions } from '../components/SelectionReplyButton'
import { BackgroundRail, useBackgroundJobs } from '../components/BackgroundRail'

export interface ThreadViewProps {
  session: ComputerSession
  threadId: string
  /** Called when a turn starts or ends so lists can refresh their indicators. */
  onActivityChange?(active: boolean): void
  /** The computer's name, for the model sheet's permission note. */
  computerName?: string
  /** The title bar: the thread's title and place, with the model button the thread view adds to it. */
  header?: ThreadHeader
  /** Opens another thread of this computer: a subagent's, from the background work above the composer. */
  onOpenThread?(threadId: string): void
}

/** The first message the reader sees, and where its row is on screen. */
function topRow(scroller: HTMLElement): { id: string; at: number } | undefined {
  const top = scroller.getBoundingClientRect().top
  for (const row of Array.from(scroller.querySelectorAll('[data-item-id]'))) {
    const box = row.getBoundingClientRect()
    if (box.bottom > top) return { id: row.getAttribute('data-item-id')!, at: box.top }
  }
  return undefined
}

/** A message's row in `scroller` now: a page can move it into another turn, drawn anew. */
const rowOf = (scroller: HTMLElement, id: string) => scroller.querySelector(`[data-item-id="${CSS.escape(id)}"]`)

const nextFrame = () => new Promise<void>((resolve) => { requestAnimationFrame(() => resolve()) })

export function ThreadView({ session, threadId, onActivityChange, computerName, header, onOpenThread }: ThreadViewProps) {
  const thread = useThread(session, threadId)
  // What the thread runs in the background, above the composer: subagents, commands, monitors, wake-ups.
  const background = useBackgroundJobs(session, threadId)
  const stopBackground = useCallback((job: BackgroundJob) => session.background?.stop(threadId, job) ?? Promise.resolve(), [session, threadId])
  // The context ring shows only on a wide screen, so only there is the context read.
  const wide = useIsWide()
  const settings = useThreadSettings(session, threadId, computerName, wide && !!header, thread.active)
  // The title bar's state: a running reply; else a question or approval waiting (here, or in the computer's lists); else
  // a failed last turn as the lists say it.
  const liveState = useMemo((): ThreadLiveState | undefined => {
    if (thread.active) return { kind: 'working' }
    if (thread.display.questions.length > 0 || header?.status?.state === 'awaiting_input') return { kind: 'waiting' }
    if (header?.status?.state === 'failed') return { kind: 'failed', ...(header.status.error ? { error: header.status.error } : {}) }
    return undefined
  }, [thread.active, thread.display.questions.length, header?.status?.state, header?.status?.error])
  // While a compaction runs it holds the queue; Send now on the first message skips it.
  const compacting = thread.active && thread.items.some((item) => item.kind === 'compaction' && item.status === 'streaming')
  const hold = useMemo(() => (compacting ? {} : null), [compacting])
  const queue = useThreadQueue(session, threadId, thread.active, hold)
  const scroller = useRef<HTMLDivElement>(null)
  const transcript = useRef<HTMLDivElement>(null)
  // Follow the stream while the reader is at the end; leave them alone once they move up, even a little.
  const { following, away, setFollowing, toEnd: followToEnd, land } = useFollowEnd(scroller, transcript)
  // Words to add to the draft (Add to draft on a reply), for the thread they came from: the composer is made again for
  // another thread, and must not add them there.
  const [addition, setAddition] = useState<{ text: string; key: number; threadId: string }>()
  const [draftLength, setDraftLength] = useState(0)
  /**
   * While a page of older messages is on its way: the oldest message shown, and the message the reader sees at the top
   * and where its row is on screen (kept up to date until the page comes). Once that oldest message is no longer the
   * oldest, the page is in front, and the reader's message is put back where it was.
   */
  const prepended = useRef<{ first: string | undefined; id?: string; at?: number }>()
  /** Lets go of the row held in place after older messages came in. */
  const letGo = useRef<() => void>()
  useEffect(() => () => letGo.current?.(), [])
  // Going to the end (Go to latest, a message sent) lets go of it first.
  const toEnd = useCallback(() => {
    letGo.current?.()
    followToEnd()
  }, [followToEnd])
  const oldest = thread.items.find((entry) => entry.id !== 'local-earlier')?.id
  const addToDraft = useCallback((text: string) => setAddition({ text, key: Date.now(), threadId }), [threadId])
  const send = thread.send
  const approvePlan = useCallback(async (markdown: string) => {
    // Like the desktop's plan card: approve, then build.
    await send(planApprovalText(markdown), { mode: 'build' })
  }, [send])
  useEffect(() => { onActivityChange?.(thread.active) }, [thread.active, onActivityChange])

  // A view that follows the end stays on it as the conversation changes. Older messages put in front keep what the
  // reader looks at in place. The browser may have done that already (it keeps what is on screen in place, unless the
  // view is at the very top), so the view moves by what is still off, not by what was added: rows drawn at their real
  // height meanwhile change the height too, and are not the page. The new rows are drawn at their real height a frame
  // later, so the row stays held a moment (keepInPlace).
  useLayoutEffect(() => {
    const element = scroller.current
    if (!element) return
    const held = prepended.current
    if (held && held.first !== oldest) {
      prepended.current = undefined
      if (!following.current) {
        letGo.current?.()
        const row = held.id ? rowOf(element, held.id) : null
        if (row && held.at !== undefined) letGo.current = keepInPlace(element, row, held.at, transcript.current)
        return
      }
    } else if (held) Object.assign(held, topRow(element))
    land()
  }, [thread.items, thread.display, thread.loadingEarlier, queue.items, oldest, following, land])
  useEffect(() => { if (!thread.loadingEarlier) prepended.current = undefined }, [thread.loadingEarlier])
  // A row drawn at its real height while the page is on its way moves what the reader sees, with no scroll: what they
  // see then is what the page keeps in place.
  useEffect(() => {
    const element = scroller.current
    if (!element || !transcript.current || typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver(() => {
      const held = prepended.current
      if (held) Object.assign(held, topRow(element))
    })
    observer.observe(transcript.current)
    return () => observer.disconnect()
  }, [])

  // Near the top of a long thread, the page before the oldest message shown comes from the computer.
  const loadEarlier = thread.loadEarlier
  const earlierLoadable = thread.display.earlier?.loadable === true
  const readEarlier = useCallback(() => {
    const element = scroller.current
    if (!element || !loadEarlier || !earlierLoadable || thread.loadingEarlier) return
    if (element.scrollTop > 200) return
    prepended.current = { first: oldest, ...topRow(element) }
    void loadEarlier()
  }, [loadEarlier, earlierLoadable, thread.loadingEarlier, oldest])
  // A thread shorter than the screen has nothing to scroll: read on until it fills the screen or nothing is left.
  useEffect(() => {
    const element = scroller.current
    if (element && element.scrollHeight <= element.clientHeight) readEarlier()
  }, [thread.items, readEarlier])

  useEffect(() => { setFollowing(true); setAddition(undefined) }, [threadId, setFollowing])

  // A sent reply's quote goes to the message it quoted; one not loaded yet is loaded first, page by page, as the
  // bot chat's quotes do.
  const latest = useRef(thread)
  latest.current = thread
  const showQuoted = useCallback(async (id: string) => {
    const find = () => scroller.current?.querySelector<HTMLElement>(`[data-item-id="${CSS.escape(id)}"]`) ?? null
    let element = find()
    for (let pages = 0; !element && pages < 40; pages += 1) {
      const before = latest.current
      if (!before.loadEarlier || before.display.earlier?.loadable !== true || before.items.some((item) => item.id === id)) break
      // A read moved on when the computer has fewer older messages left, or the oldest message shown changed (the line
      // saying more are on the computer stays until the last page). A page can hold only messages the phone does not
      // show, so the rows alone do not tell.
      const progress = (state: typeof before) =>
        `${state.display.earlier?.count ?? 0}\n${state.items.find((item) => item.id !== 'local-earlier')?.id ?? ''}`
      const at = progress(before)
      await before.loadEarlier()
      for (let frame = 0; frame < 10 && progress(latest.current) === at; frame += 1) await nextFrame()
      if (progress(latest.current) === at) break
      element = find()
    }
    for (let frame = 0; frame < 10 && !(element = find()); frame += 1) await nextFrame()
    if (!element) return
    letGo.current?.()
    setFollowing(false)
    element.scrollIntoView({ block: 'center', behavior: 'smooth' })
    element.classList.remove('is-shown')
    void element.offsetWidth
    element.classList.add('is-shown')
    window.setTimeout(() => element!.classList.remove('is-shown'), 1400)
  }, [setFollowing])
  const onShowQuoted = useCallback((id: string) => { void showQuoted(id) }, [showQuoted])

  return (
    <SpeechProvider speech={session.speech} scope={threadId}>
    <ShowQuotedContext.Provider value={onShowQuoted}>
    <div className="m-thread m-thread--timeline">
      {header && <ThreadTitleBar header={header} settings={settings} state={liveState} wide={wide} />}
      <div
        ref={scroller}
        className="m-thread__scroll"
        data-overscroll=""
        {...{ [QUOTE_SOURCE_ATTRIBUTE]: '' }}
        onScroll={(event) => {
          // While older messages are on their way, what the reader sees now.
          const held = prepended.current
          if (held) Object.assign(held, topRow(event.currentTarget))
          readEarlier()
        }}
      >
        <div ref={transcript} className="m-transcript" role="log" aria-live="polite" aria-busy={thread.active || undefined}>
          {thread.loading && <div className="m-loading m-loading--late"><Spinner label="Loading thread" /></div>}
          {thread.loadingEarlier && <div className="m-loading"><Spinner label="Loading earlier messages" /></div>}
          {!thread.loading && thread.openError && thread.items.length === 0 && (
            <div className="m-empty" role="alert">
              <h2 className="m-empty__title">Could not open this thread</h2>
              <p className="m-empty__body">{thread.openError}</p>
              <div className="m-empty__actions"><Button onClick={thread.retry}>Try again</Button></div>
            </div>
          )}
          {!thread.loading && !thread.openError && thread.items.length === 0 && (
            <div className="m-start-hero">
              <ThreadWelcome key={threadId} seed={threadId} draftLength={draftLength} />
            </div>
          )}
          {!thread.loading && (thread.items.length > 0 || thread.display.questions.length > 0) && (
            <ThreadPicturesProvider session={session} threadId={threadId} computerName={computerName}>
            <Timeline
              items={thread.items}
              display={thread.display}
              active={thread.active}
              onApprovePlan={approvePlan}
              onAddToDraft={addToDraft}
              onAnswer={thread.answer}
              onDismiss={thread.dismiss}
              selectionKey={threadId}
            />
            </ThreadPicturesProvider>
          )}
          {thread.active && <div className="m-tl-reply-gap" data-reply-gap aria-hidden />}
          {!thread.loading && <QueuedMessages queue={queue} />}
        </div>
      </div>
      <div className="m-thread__composer">
        {thread.items.length > 0 && <JumpToLatest live={thread.active} shown={away} onClick={toEnd} />}
        <ReadAloudBar />
        <SelectionActions source={scroller} />
        {thread.error && <DismissibleNotice onDismiss={thread.clearError} needsAction={thread.errorNeedsAction}>{thread.error}</DismissibleNotice>}
        {queue.error && <DismissibleNotice onDismiss={queue.clearError}>{queue.error}</DismissibleNotice>}
        <BackgroundRail jobs={background.jobs} {...(background.access ? { access: background.access } : {})} threadId={threadId} onStop={stopBackground} {...(onOpenThread ? { onOpenThread } : {})} />
        <ThreadComposer key={threadId} session={session} threadId={threadId} thread={thread} queue={queue} settings={settings} addition={addition?.threadId === threadId ? addition : undefined} onDraftLength={setDraftLength} onSend={toEnd} />
      </div>
    </div>
    </ShowQuotedContext.Provider>
    </SpeechProvider>
  )
}
