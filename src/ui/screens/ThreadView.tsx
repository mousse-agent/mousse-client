import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ComputerSession } from '../../connection/types'
import type { BackgroundJob } from '../../connection/backgroundWork'
import { useThread } from '../hooks/useThread'
import { useThreadQueue } from '../hooks/useThreadQueue'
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
  const stick = useRef(true)
  const [away, setAway] = useState(false)
  // Words to add to the draft (Add to draft on a reply), for the thread they came from: the composer is made again for
  // another thread, and must not add them there.
  const [addition, setAddition] = useState<{ text: string; key: number; threadId: string }>()
  const [draftLength, setDraftLength] = useState(0)
  /**
   * The scroll height and the oldest message shown when a page of older messages was asked for: once that message
   * is no longer the oldest, the page is in front, and the reader is moved down by what it added.
   */
  const prepended = useRef<{ height: number; first: string | undefined }>()
  const oldest = thread.items.find((entry) => entry.id !== 'local-earlier')?.id
  const addToDraft = useCallback((text: string) => setAddition({ text, key: Date.now(), threadId }), [threadId])
  const send = thread.send
  const approvePlan = useCallback(async (markdown: string) => {
    // Like the desktop's plan card: approve, then build.
    await send(planApprovalText(markdown), { mode: 'build' })
  }, [send])
  const jump = useCallback(() => {
    const element = scroller.current
    if (!element) return
    stick.current = true
    setAway(false)
    element.scrollTo({ top: element.scrollHeight, behavior: 'smooth' })
  }, [])

  // Sending brings the reader to the end at once and keeps them there while the reply comes. A smooth scroll would
  // pass through scroll events far from the end, which let go of the end before it arrives.
  const toEnd = useCallback(() => {
    const element = scroller.current
    if (!element) return
    stick.current = true
    setAway(false)
    element.scrollTop = element.scrollHeight
  }, [])

  useEffect(() => { onActivityChange?.(thread.active) }, [thread.active, onActivityChange])

  // Follow the stream while the reader is at the bottom; leave them alone if they scrolled up. Older messages put in
  // front keep what the reader looks at in place.
  useLayoutEffect(() => {
    const element = scroller.current
    if (!element) return
    const held = prepended.current
    if (held && held.first !== oldest) {
      prepended.current = undefined
      if (!stick.current) {
        element.scrollTop += element.scrollHeight - held.height
        return
      }
    }
    if (stick.current) element.scrollTop = element.scrollHeight
  }, [thread.items, thread.display, queue.items, oldest])
  useEffect(() => { if (!thread.loadingEarlier) prepended.current = undefined }, [thread.loadingEarlier])

  // Near the top of a long thread, the page before the oldest message shown comes from the computer.
  const loadEarlier = thread.loadEarlier
  const earlierLoadable = thread.display.earlier?.loadable === true
  const readEarlier = useCallback(() => {
    const element = scroller.current
    if (!element || !loadEarlier || !earlierLoadable || thread.loadingEarlier) return
    if (element.scrollTop > 200) return
    prepended.current = { height: element.scrollHeight, first: oldest }
    void loadEarlier()
  }, [loadEarlier, earlierLoadable, thread.loadingEarlier, oldest])
  // A thread shorter than the screen has nothing to scroll: read on until it fills the screen or nothing is left.
  useEffect(() => {
    const element = scroller.current
    if (element && element.scrollHeight <= element.clientHeight) readEarlier()
  }, [thread.items, readEarlier])

  useEffect(() => { stick.current = true; setAddition(undefined) }, [threadId])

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
      const first = before.items[0]?.id
      await before.loadEarlier()
      for (let frame = 0; frame < 10 && latest.current.items[0]?.id === first; frame += 1) await nextFrame()
      if (latest.current.items[0]?.id === first) break
      element = find()
    }
    for (let frame = 0; frame < 10 && !(element = find()); frame += 1) await nextFrame()
    if (!element) return
    stick.current = false
    setAway(true)
    element.scrollIntoView({ block: 'center', behavior: 'smooth' })
    element.classList.remove('is-shown')
    void element.offsetWidth
    element.classList.add('is-shown')
    window.setTimeout(() => element!.classList.remove('is-shown'), 1400)
  }, [])
  const onShowQuoted = useCallback((id: string) => { void showQuoted(id) }, [showQuoted])

  // The view shrinks when the composer unfolds or grows (or the keyboard opens), and the conversation grows after it
  // is drawn (a picture loads, a card opens, a group folds): a reader at the end stays there.
  useEffect(() => {
    const element = scroller.current
    if (!element || typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver(() => { if (stick.current) element.scrollTop = element.scrollHeight })
    observer.observe(element)
    if (transcript.current) observer.observe(transcript.current)
    return () => observer.disconnect()
  }, [])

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
          const element = event.currentTarget
          // Stay pinned within 80px of the bottom, like the desktop.
          const distance = element.scrollHeight - element.scrollTop - element.clientHeight
          stick.current = distance < 80
          setAway(!stick.current)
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
        {thread.items.length > 0 && <JumpToLatest live={thread.active} shown={away} onClick={jump} />}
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
