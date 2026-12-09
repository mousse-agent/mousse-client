import { X } from './icons'

/**
 * An error above the composer that needs the person to act (a message that did not send): it stays until they close
 * it, with the close button or a tap on it, or act. Passing errors are toasts (toast/toastStore.ts).
 */
export function DismissibleNotice({ children, onDismiss }: { children: string; onDismiss(): void }) {
  return (
    <div className="m-notice m-notice--error m-notice--dismissible" role="alert" onClick={onDismiss}>
      <span className="m-notice__text">{children}</span>
      <button
        type="button"
        className="m-notice__close"
        aria-label="Dismiss"
        onClick={(event) => {
          event.stopPropagation()
          onDismiss()
        }}
      >
        <X size={18} aria-hidden />
      </button>
    </div>
  )
}
