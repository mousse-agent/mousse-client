// What an approval would run, while it waits and in the row that keeps the answer: the command (or file) as code with its
// real line breaks and colours, then every other argument of the call by name.
import { useMemo } from 'react'
import { approvalCode, fieldLanguage, type ApprovalPrompt } from './approvalPrompt'
import { htmlLines, useHighlight } from './useHighlight'

export function ApprovalDetail({ prompt }: { prompt: ApprovalPrompt }) {
  if (!prompt.main && !prompt.fields.length) return null
  return (
    <div className="m-tl-approval">
      <div className="m-tl-approval__scroll" role="group" aria-label="Details" tabIndex={0}>
        <ApprovalBody prompt={prompt} />
      </div>
    </div>
  )
}

/** The same without its box. `without` leaves out an argument that shows elsewhere on the card. */
export function ApprovalBody({ prompt, without }: { prompt: ApprovalPrompt; without?: string }) {
  const { code, language, rest } = approvalCode(prompt)
  const fields = prompt.fields.filter((field) => field.name !== without)
  return (
    <>
      {prompt.main && <div className="m-tl-approval__main"><CodeLines code={code} language={language} />{rest}</div>}
      {fields.length > 0 && (
        <dl className="m-tl-approval__fields">
          {fields.map((field) => (
            <div key={field.name}>
              <dt>{field.name}: </dt>
              <dd>{field.value ? <FieldValue value={field.value} language={fieldLanguage(prompt, field.name)} /> : '(empty)'}</dd>
            </div>
          ))}
        </dl>
      )}
    </>
  )
}

function FieldValue({ value, language }: { value: string; language?: string }) {
  const html = useHighlight(value, language)
  return html !== undefined ? <span className="hljs" dangerouslySetInnerHTML={{ __html: html }} /> : <>{value}</>
}

/** Code where each line's wrapped part hangs, so a long line still reads as one. Plain until its colours are ready. */
function CodeLines({ code, language }: { code: string; language?: string }) {
  const html = useHighlight(code, language)
  const colored = useMemo(() => (html === undefined ? undefined : htmlLines(html)), [html])
  const lines = code.split('\n')
  const end = (index: number) => (index < lines.length - 1 ? '\n' : '')
  return colored?.length === lines.length
    ? <>{colored.map((line, index) => <span key={index} className="m-tl-approval__line hljs" dangerouslySetInnerHTML={{ __html: line + end(index) }} />)}</>
    : <>{lines.map((line, index) => <span key={index} className="m-tl-approval__line">{line + end(index)}</span>)}</>
}
