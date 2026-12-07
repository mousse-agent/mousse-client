import type { ReactNode } from 'react'
import logoOutlineSvg from '../assets/mousse_logo_icon_outline.svg?raw'

export interface EmptyStateProps {
  title: ReactNode
  body?: ReactNode
  actions?: ReactNode
  /** Show the outline Mousse mark above the title, as on a new thread. */
  logo?: boolean
}

/** The desktop's empty-thread hero: accent aura, the outline Mousse mark, 26px title. */
export function EmptyState({ title, body, actions, logo = true }: EmptyStateProps) {
  return (
    <div className="m-empty">
      <div className="m-empty__aura" aria-hidden="true" />
      {logo && <div className="m-new-thread__logo m-empty__logo" aria-hidden="true" dangerouslySetInnerHTML={{ __html: logoOutlineSvg }} />}
      <h2 className="m-empty__title">{title}</h2>
      {body && <p className="m-empty__body">{body}</p>}
      {actions && <div className="m-empty__actions">{actions}</div>}
    </div>
  )
}
