// The composer's emoji picker as a bottom sheet: search by name, the recent picks kept on this phone, then the
// catalog's groups. A pick goes in at the caret and the sheet stays open for the next one.
import { useEffect, useMemo, useState } from 'react'
import { emojiGroups, emojiSearch, loadRecentEmoji, rememberEmoji, type Emoji } from '../lib/emoji'
import { SearchField } from './primitives'
import { Sheet } from './Sheet'

export function EmojiSheet({ open, onClose, onPick }: { open: boolean; onClose(): void; onPick(emoji: string): void }) {
  const [query, setQuery] = useState('')
  // Read when the sheet opens: the recent row stays put under the finger while picks are made.
  const [recent, setRecent] = useState<string[]>([])
  const [group, setGroup] = useState<string>()
  useEffect(() => {
    if (!open) return
    setRecent(loadRecentEmoji())
    setQuery('')
  }, [open])
  const groups = emojiGroups()
  const names = useMemo(() => new Map(groups.flatMap((entry) => entry.items.map((item) => [item.emoji, item.name] as const))), [groups])
  const found = useMemo(() => (query.trim() ? emojiSearch(query) : undefined), [query])
  const pick = (emoji: string) => {
    rememberEmoji(emoji)
    onPick(emoji)
  }
  const shownGroups = group ? groups.filter((entry) => entry.id === group) : groups

  return (
    <Sheet open={open} title="Emoji" onClose={onClose}>
      <SearchField value={query} onChange={setQuery} placeholder="Search emoji" />
      {found ? (
        found.length ? <EmojiGrid label="Results" items={found} onPick={pick} /> : <p className="m-sheet__lead">No emoji match.</p>
      ) : (
        <>
          <div className="m-chips m-emoji__groups" role="tablist" aria-label="Emoji groups">
            <button type="button" role="tab" className="m-chip" aria-selected={!group} aria-pressed={!group} onClick={() => setGroup(undefined)}>All</button>
            {groups.map((entry) => (
              <button key={entry.id} type="button" role="tab" className="m-chip" aria-selected={group === entry.id} aria-pressed={group === entry.id} onClick={() => setGroup(entry.id)}>
                {entry.title}
              </button>
            ))}
          </div>
          {!group && recent.length > 0 && (
            <EmojiGrid label="Recent" items={recent.map((emoji) => ({ emoji, name: names.get(emoji) ?? emoji }))} onPick={pick} />
          )}
          {shownGroups.map((entry) => <EmojiGrid key={entry.id} label={entry.title} items={entry.items} onPick={pick} />)}
        </>
      )}
    </Sheet>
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
