// What an approval would run, on the card that asks and in the row that keeps the answer: the command (or file) as code
// with its real line breaks, then every other argument of the call by name.
import type { ApprovalPrompt } from './approvalPrompt'

export function ApprovalDetail({ prompt }: { prompt: ApprovalPrompt }) {
  if (!prompt.main && !prompt.fields.length) return null
  return (
    <div className="m-tl-approval">
      <div className="m-tl-approval__scroll" role="group" aria-label="Details" tabIndex={0}>
        {prompt.main && <div className="m-tl-approval__main">{prompt.main}</div>}
        {prompt.fields.length > 0 && (
          <dl className="m-tl-approval__fields">
            {prompt.fields.map((field) => (
              <div key={field.name}>
                <dt>{field.name}: </dt>
                <dd>{field.value || '(empty)'}</dd>
              </div>
            ))}
          </dl>
        )}
      </div>
    </div>
  )
}
