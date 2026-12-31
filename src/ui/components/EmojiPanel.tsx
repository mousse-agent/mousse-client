// The composer's emoji picker, in the keyboard's place (as WhatsApp's): a panel under the composer exactly the
// keyboard's last height, so the composer stays where it was when the keyboard gives way to it. Search by name, the
// recent picks kept on this phone, then the catalog's groups. A pick goes in at the caret and the panel stays open
// for the next one. A held message's sheet has the same emoji to react with (EmojiChoices).
import { useMemo, useState, type KeyboardEventHandler } from 'react'
import { emojiGroups, emojiSearch, loadRecentEmoji, rememberEmoji, type Emoji } from '../lib/emoji'
import { SearchField } from './primitives'

export function EmojiPanel({ id, open, onClose, onPick }: { id: string; open: boolean; onClose(): void; onPick(emoji: string): void }) {
  if (!open) return null
  return (
    <EmojiChoices id={id} className="m-emoji-panel" onPick={onPick}
      onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); onClose() } }} />
  )
}

/** Every emoji: the search, the recent picks and the catalog's groups. */
export function EmojiChoices({ className, onPick, ...region }: { id?: string; className: string; onPick(emoji: string): void; onKeyDown?: KeyboardEventHandler }) {
  const [query, setQuery] = useState('')
  // Read when it opens: the recent row stays put under the finger while picks are made.
  const [recent] = useState(loadRecentEmoji)
  const [group, setGroup] = useState<string>()
  // Searching brings up the keyboard: the panel then shrinks to the search and its results above it.
  const [searching, setSearching] = useState(false)
  const groups = emojiGroups()
  const names = useMemo(() => new Map(groups.flatMap((entry) => entry.items.map((item) => [item.emoji, item.name] as const))), [groups])
  const found = useMemo(() => (query.trim() ? emojiSearch(query) : undefined), [query])
  const pick = (emoji: string) => {
    rememberEmoji(emoji)
    onPick(emoji)
  }
  const shownGroups = group ? groups.filter((entry) => entry.id === group) : groups

  return (
    <div {...region} className={className} role="region" aria-label="Emoji" data-searching={searching || undefined}>
      <div className="m-emoji-panel__search">
        <SearchField value={query} onChange={setQuery} placeholder="Search emoji" onFocus={() => setSearching(true)} onBlur={() => setSearching(false)} />
      </div>
      {!found && (
        <div className="m-chips m-emoji__groups" role="tablist" aria-label="Emoji groups">
          <button type="button" role="tab" className="m-chip" aria-selected={!group} aria-pressed={!group} onClick={() => setGroup(undefined)}>All</button>
          {groups.map((entry) => (
            <button key={entry.id} type="button" role="tab" className="m-chip" aria-selected={group === entry.id} aria-pressed={group === entry.id} onClick={() => setGroup(entry.id)}>
              {entry.title}
            </button>
          ))}
        </div>
      )}
      <div className="m-emoji-panel__body">
        {found ? (
          found.length ? <EmojiGrid label="Results" items={found} onPick={pick} /> : <p className="m-emoji-panel__empty">No emoji match.</p>
        ) : (
          <>
            {!group && recent.length > 0 && (
              <EmojiGrid label="Recent" items={recent.map((emoji) => ({ emoji, name: names.get(emoji) ?? emoji }))} onPick={pick} />
            )}
            {shownGroups.map((entry) => <EmojiGrid key={entry.id} label={entry.title} items={entry.items} onPick={pick} />)}
          </>
        )}
      </div>
    </div>
  )
}

function EmojiGrid({ label, items, onPick }: { label: string; items: Emoji[]; onPick(emoji: string): void }) {
  return (
    <section className="m-emoji__section" aria-label={label}>
      <h3 className="m-emoji__title">{label}</h3>
      <div className="m-emoji__grid">
        {items.map((item) => (
          <button key={item.emoji} type="button" className="m-emoji__item" aria-label={item.name} title={item.name} onClick={() => onPick(item.emoji)}>
            {item.emoji}
          </button>
        ))}
      </div>
    </section>
  )
}
