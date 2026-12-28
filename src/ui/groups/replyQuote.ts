/** The desktop's reply quote: `> Sender: ` on the first line, `> ` on the rest, then a blank line. */
export function replyQuote(sender: string, text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  return lines.map((line, index) => (index === 0 ? `> ${sender}: ${line}` : `> ${line}`)).join('\n') + '\n\n'
}
