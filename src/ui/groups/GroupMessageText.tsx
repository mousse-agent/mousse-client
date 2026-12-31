import { Component, memo, type ReactNode } from 'react'
import { WithSentQuotes } from '../components/SentQuotes'
import { CodeWrapsContext, MarkdownBlocks } from '../timeline/Markdown'
import './groupText.css'
import { groupMarkdown, groupTokens, mayHaveMarks, TURNS } from './groupWords'

/** A message that cannot be drawn shows as typed, so nobody can write one that takes the channel away from the others. */
class Drawn extends Component<{ typed: string; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  override render() {
    return this.state.failed ? this.props.typed.replace(TURNS, '') : this.props.children
  }
}

const Words = ({ text, own }: { text: string; own: boolean }) => <MarkdownBlocks tokens={groupTokens(text, own)} className="m-md--person mg-md" />

/**
 * What a message says, as Markdown (`groupWords.ts` has what is read as a mark, and what a message may show). In a
 * person's, each quote it answers is a pill.
 */
export const GroupMessageText = memo(function GroupMessageText({ text, by, messageId }: { text: string; by: 'me' | 'person' | 'bot'; messageId: string }) {
  if (!mayHaveMarks(text)) return <>{text}</>
  const marked = groupMarkdown(text)
  if (marked === undefined) return <>{text.replace(TURNS, '')}</>
  const draw = (part: string) => (
    <Drawn key={part} typed={part}>
      <Words text={part} own={by === 'me'} />
    </Drawn>
  )
  return (
    <CodeWrapsContext.Provider value={false}>
      {by === 'bot' ? draw(marked) : <WithSentQuotes text={marked} messageId={messageId} render={draw} />}
    </CodeWrapsContext.Provider>
  )
})
