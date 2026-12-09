// Structured cards on a bot's message (facts, checklist, progress, gallery, automation, offer, sandbox),
// ported from mousse/src/renderer/components/bots/BotCards.tsx and BotStartedCards.tsx.
import { useEffect, useState, type ReactNode } from 'react'
import type {
  BotAutomationCard,
  BotLaunchAnswer,
  BotChecklistCard,
  BotChecklistState,
  BotOfferCard,
  BotSandboxCard,
  BotFactsCard,
  BotProgressCard,
  BotRemoteGalleryCard,
  BotRunItem,
  ComputerBots,
  RemoteBotCard,
} from '../../connection/bots'
import { Circle, CircleAlert, CircleCheck, CircleDotDashed, CircleMinus, Clock, Paperclip, ArrowTurnForward } from '../components/icons'
import { openLink } from '../timeline/actions'
import { offerStateText, sandboxTitle } from './botChatShape'
import { BOT_SANDBOX_ALLOW_ONCE, BOT_SANDBOX_KEEP_ALLOWING } from './botAsks'
import { BotImageFiles } from './BotImages'

/** A fact's value: plain words with inline `code`, **bold**, and [links](url). */
export function CardValue({ text }: { text: string }) {
  const parts: ReactNode[] = []
  const pattern = /`([^`]+)`|\*\*([^*]+)\*\*|\[([^\]\n]+)\]\(([^)\s]+)\)/g
  let at = 0
  for (const match of text.matchAll(pattern)) {
    const index = match.index ?? 0
    if (index > at) parts.push(text.slice(at, index))
    const key = `${index}`
    if (match[1] !== undefined) parts.push(<code key={key} className="bot-card-code">{match[1]}</code>)
    else if (match[2] !== undefined) parts.push(<strong key={key}>{match[2]}</strong>)
    else {
      const href = match[4]!
      const safe = /^https?:\/\//i.test(href)
      parts.push(
        safe
          ? <a key={key} href={href} onClick={(event) => { event.preventDefault(); openLink(href) }}>{match[3]}</a>
          : <span key={key}>{match[3]}</span>,
      )
    }
    at = index + match[0].length
  }
  if (at < text.length) parts.push(text.slice(at))
  return <>{parts}</>
}

function FactsCard({ card }: { card: BotFactsCard }) {
  return (
    <section className="bot-card bot-facts" aria-label={card.title ?? 'Details'}>
      {card.title && <p className="bot-card-title">{card.title}</p>}
      <dl className="bot-facts-rows">
        {card.rows.map((row, index) => (
          <div key={index} className="bot-facts-row">
            <dt>{row.label}</dt>
            <dd><CardValue text={row.value} /></dd>
          </div>
        ))}
      </dl>
    </section>
  )
}

const CHECK_ICON: Record<BotChecklistState, typeof Circle> = { done: CircleCheck, doing: CircleDotDashed, todo: Circle, skipped: CircleMinus }
const CHECK_LABEL: Record<BotChecklistState, string> = { done: 'Done', doing: 'In progress', todo: 'To do', skipped: 'Skipped' }

function ChecklistCard({ card }: { card: BotChecklistCard }) {
  return (
    <section className="bot-card bot-checklist" aria-label={card.title ?? 'Checklist'}>
      {card.title && <p className="bot-card-title">{card.title}</p>}
      <ul>
        {card.items.map((item, index) => {
          const Icon = CHECK_ICON[item.state]
          return (
            <li key={index} className={`is-${item.state}`}>
              <Icon size={15} aria-hidden />
              <span><span className="m-sr-only">{CHECK_LABEL[item.state]}: </span>{item.text}</span>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

function ProgressCard({ card }: { card: BotProgressCard }) {
  const share = card.total > 0 ? Math.min(1, Math.max(0, card.done / card.total)) : 0
  return (
    <section className="bot-card bot-progress" aria-label={card.label}>
      <p className="bot-progress-head">
        <span className="bot-progress-label">{card.label}</span>
        <span className="bot-progress-count">{card.done} of {card.total}</span>
      </p>
      <div className="bot-progress-track" role="progressbar" aria-label={card.label} aria-valuemin={0} aria-valuemax={card.total} aria-valuenow={card.done}>
        <div className="bot-progress-fill" style={{ width: `${(share * 100).toFixed(1)}%` }} />
      </div>
      {card.note && <p className="bot-progress-note">{card.note}</p>}
    </section>
  )
}

function GalleryCard({ card, bots, botId, messageId }: { card: BotRemoteGalleryCard; bots: ComputerBots; botId: string; messageId: string }) {
  const withIndex = card.files.filter((file): file is { name: string; caption?: string; index: number } => file.index !== undefined)
  const withoutIndex = card.files.filter((file) => file.index === undefined)
  return (
    <section className="bot-card bot-gallery" aria-label={card.title ?? 'Pictures'}>
      {card.title && <p className="bot-card-title">{card.title}</p>}
      {withIndex.length > 0 && (
        <BotImageFiles
          bots={bots}
          botId={botId}
          messageId={messageId}
          indexedFiles={withIndex.map((file) => ({ name: file.caption ?? file.name, index: file.index }))}
        />
      )}
      {withoutIndex.length > 0 && (
        <div className="bot-you-files">
          {withoutIndex.map((file, index) => (
            <span key={index} className="bot-file-pill"><Paperclip size={12} aria-hidden />{file.caption ?? file.name}</span>
          ))}
        </div>
      )}
    </section>
  )
}

export function BotAutomationRow({ card, runs, onOpenAbout }: {
  card: BotAutomationCard
  runs?: readonly BotRunItem[]
  onOpenAbout?(): void
}) {
  const run = runs?.find((entry) => entry.jobId === card.jobId)
  const gone = runs !== undefined && !run
  const paused = run?.paused === true
  const note = gone ? 'Removed' : paused ? 'Paused' : null
  const line = run?.label ?? card.label
  return (
    <div className="bot-started-card" data-testid="bot-automation-card" data-state={gone ? 'removed' : paused ? 'paused' : 'on'}>
      <span className="bot-started-card__icon" aria-hidden><Clock size={14} /></span>
      <span className="bot-started-card__body">
        <span className="bot-started-card__head">
          <span className="bot-started-card__title">{card.name}</span>
          <span className="bot-started-card__tag">Automation</span>
        </span>
        <span className="bot-started-card__line">
          {note && <span className="bot-started-card__note">{note} · </span>}
          {line}
        </span>
      </span>
      {!gone && onOpenAbout && (
        <button type="button" className="bot-started-card__action" onClick={onOpenAbout}>
          Manage
        </button>
      )}
    </div>
  )
}

/** A read-only notice Mousse made in the chat (an offer, a sandbox failure): what happened, and what to do on the computer. */
function NoticeCard({ kind, icon, title, lines, footnote, children }: { kind: string; icon: ReactNode; title: string; lines: readonly string[]; footnote: string; children?: ReactNode }) {
  return (
    <section className="bot-started-card bot-notice-card" data-testid={`bot-${kind}-card`} aria-label={title}>
      <span className={`bot-started-card__icon bot-notice-card__icon--${kind}`} aria-hidden>{icon}</span>
      <span className="bot-started-card__body">
        <span className="bot-started-card__title bot-notice-card__title">{title}</span>
        {lines.map((line, index) => <span key={index} className="bot-notice-card__line">{line}</span>)}
        {children}
        <span className="bot-notice-card__foot">{footnote}</span>
      </span>
    </section>
  )
}

function OfferCard({ card }: { card: BotOfferCard }) {
  const state = offerStateText(card)
  return (
    <NoticeCard kind="offer" icon={<ArrowTurnForward size={14} />} title={card.to ? `Offer for ${card.to}` : 'Offer'}
      lines={[card.message, ...(state ? [state] : [])]} footnote="Send it from your computer" />
  )
}

const failureText = (error: unknown) => (error instanceof Error && error.message ? error.message : 'Something went wrong.')

/**
 * The card Mousse posts when the sandbox can't start (desktop BotSandboxCardRow). A background command it keeps for the
 * owner offers Allow once and Keep allowing (`bots.sandbox.launch`) while the bot's computer still keeps it; once that
 * computer says it no longer does (answered, here or elsewhere, or dropped) the card settles. The command shows in full:
 * a phone has no tooltip to name it.
 */
function SandboxCard({ card, bots, botId }: { card: BotSandboxCard; bots: ComputerBots; botId: string }) {
  const launch = card.launch
  // Whether the bot's computer still keeps the command; unknown until it says (a phone at Use isn't told).
  const [kept, setKept] = useState<boolean | undefined>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  useEffect(() => {
    if (!launch || !bots.keptLaunches) return
    let live = true
    bots.keptLaunches(botId).then((ids) => { if (live) setKept(ids.includes(launch.id)) }, () => undefined)
    return () => { live = false }
  }, [bots, botId, launch])
  const allow = async (answer: BotLaunchAnswer) => {
    if (!launch || !bots.answerLaunch || busy) return
    setBusy(true)
    setError(undefined)
    try {
      setKept((await bots.answerLaunch(botId, launch, answer)).includes(launch.id))
    } catch (failure) {
      // Gone or changed meanwhile: the card shows what holds now; anything else says why.
      const ids = await bots.keptLaunches?.(botId).catch(() => undefined)
      if (ids) setKept(ids.includes(launch.id))
      if (!ids || ids.includes(launch.id)) setError(failureText(failure))
    } finally {
      setBusy(false)
    }
  }
  const waiting = launch && kept !== false
  return (
    <NoticeCard kind="sandbox" icon={<CircleAlert size={14} />} title={sandboxTitle(card)}
      lines={[card.text]} footnote="Fix it or turn it off on your computer">
      {card.detail && (
        <details className="bot-sandbox-detail">
          <summary>Details</summary>
          <span className="bot-sandbox-detail__text">{card.detail}</span>
        </details>
      )}
      {waiting && (
        <span className="bot-sandbox-launch">
          <code className="bot-card-code bot-sandbox-launch__command">{launch.command}</code>
          <span className="bot-ask-buttons" role="group" aria-label="Kept command">
            <button type="button" disabled={busy || !bots.answerLaunch} title={`Runs it once outside the sandbox: ${launch.command}`} onClick={() => void allow('allow_once')}>{BOT_SANDBOX_ALLOW_ONCE}</button>
            <button type="button" disabled={busy || !bots.answerLaunch} title="Background commands run outside the sandbox while it can't start here, then it runs. You can remove this in Sandbox" onClick={() => void allow('keep_allowing')}>{BOT_SANDBOX_KEEP_ALLOWING}</button>
          </span>
          {!bots.answerLaunch && <span className="bot-ask-refusal" role="note">Update Mousse on the computer to answer this from your phone.</span>}
        </span>
      )}
      {error && <span className="bot-file-ask__refused" role="alert">{error}</span>}
    </NoticeCard>
  )
}

/** Attachment indices already displayed inside a message's gallery cards, so the strip above the text skips them. */
export function galleryIndices(cards: readonly RemoteBotCard[] | undefined): ReadonlySet<number> {
  const indices = new Set<number>()
  for (const card of cards ?? []) {
    if (card.type === 'gallery') {
      for (const file of card.files) if (file.index !== undefined) indices.add(file.index)
    }
  }
  return indices
}

/**
 * A message's cards in the order the bot made them. A background command (watcher) is not drawn here, as on the
 * computer: a running one is listed above the composer with its Stop, and the message's steps name it.
 */
export function BotCards({ cards, bots, botId, messageId, runs, onOpenAbout }: {
  cards: readonly RemoteBotCard[]
  bots: ComputerBots
  botId: string
  messageId: string
  runs?: readonly BotRunItem[]
  onOpenAbout?(): void
}) {
  if (!cards.some((card) => card.type !== 'watcher')) return null
  return (
    <div className="bot-cards">
      {cards.map((card, index) => {
        if (card.type === 'facts') return <FactsCard key={index} card={card} />
        if (card.type === 'checklist') return <ChecklistCard key={index} card={card} />
        if (card.type === 'progress') return <ProgressCard key={index} card={card} />
        if (card.type === 'gallery') return <GalleryCard key={index} card={card} bots={bots} botId={botId} messageId={messageId} />
        if (card.type === 'offer') return <OfferCard key={index} card={card} />
        if (card.type === 'sandbox') return <SandboxCard key={index} card={card} bots={bots} botId={botId} />
        if (card.type === 'automation') return <BotAutomationRow key={index} card={card} runs={runs} onOpenAbout={onOpenAbout} />
        return null
      })}
    </div>
  )
}
