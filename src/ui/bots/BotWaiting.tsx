// What a bot asked and its owner has not answered, in the bar above the message box (docs/plans/bot-asks-one-thing.md in
// the desktop repo): one question in its own words with its likeliest answer, and the others behind the bar's count.
// While one of them is on screen in the chat, only a line that opens the list shows. A tap on a question closes the
// list and shows it in the chat, with what it is about and all its answers.
import { useState } from 'react'
import type { WaitingItem } from './botChatShape'
import { BOX_RANK, BoxAction, BoxRow, type BoxBarItem } from '../components/BoxBar'
import { CircleHelp } from '../components/icons'

export function waitingRows({ items, asking, onAnswer, onShow }: {
  /** Those not on screen in the chat, the first one first. */
  items: readonly WaitingItem[]
  /** One of them is on screen in the chat, with its answers. */
  asking: boolean
  /** Sends an item's likeliest answer; true once it went through. */
  onAnswer(item: WaitingItem): Promise<boolean>
  onShow(item: WaitingItem): void
}): BoxBarItem[] {
  return items.map((item) => ({
    key: `question:${item.id}`,
    rank: BOX_RANK.asks,
    row: <Question item={item} onAnswer={onAnswer} onShow={onShow} />,
    ...(asking ? { closed: { words: `${items.length} more waiting for you`, icon: <CircleHelp size={16} />, count: items.length } } : {}),
  }))
}

function Question({ item, onAnswer, onShow }: { item: WaitingItem; onAnswer(item: WaitingItem): Promise<boolean>; onShow(item: WaitingItem): void }) {
  const [sending, setSending] = useState(false)
  return (
    <BoxRow label="Waiting for you" icon={<CircleHelp size={16} />} title={item.words} onOpen={() => onShow(item)}>
      {item.answer && (
        <BoxAction disabled={sending} onClick={() => {
          setSending(true)
          // One that went through goes once the question comes back answered.
          void onAnswer(item).then((sent) => { if (!sent) setSending(false) }, () => setSending(false))
        }}>{item.answer}</BoxAction>
      )}
    </BoxRow>
  )
}
