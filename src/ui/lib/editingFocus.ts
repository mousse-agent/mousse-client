// Tells the Android app when a text field in the page has focus, so a selection there keeps the system menu (Paste,
// Cut) while picked message words get only the app's own bar (SelectionMenu.java).
import { Capacitor, registerPlugin } from '@capacitor/core'

interface MousseSelectionPlugin {
  setEditing(options: { editing: boolean }): Promise<void>
}

/** True for a text field: a text input, a textarea or editable content. */
export function isEditable(element: Element | null): boolean {
  if (!element) return false
  if (element instanceof HTMLTextAreaElement) return !element.readOnly
  if (element instanceof HTMLInputElement) return !element.readOnly && !['button', 'checkbox', 'radio', 'range', 'submit', 'reset', 'file', 'color', 'image', 'hidden'].includes(element.type)
  return element instanceof HTMLElement && element.isContentEditable === true
}

/** Starts reporting focus to the app; returns the stop. Does nothing outside the Android app. */
export function watchEditingFocus(report?: (editing: boolean) => void): () => void {
  let send = report
  if (!send) {
    if (Capacitor.getPlatform() !== 'android') return () => undefined
    const plugin = registerPlugin<MousseSelectionPlugin>('MousseSelection')
    send = (editing) => { void plugin.setEditing({ editing }).catch(() => undefined) }
  }
  let last: boolean | undefined
  const update = () => {
    const editing = isEditable(document.activeElement)
    if (editing !== last) { last = editing; send!(editing) }
  }
  // Focus leaving a field lands on the next element only after focusout: read it once it has.
  const left = () => queueMicrotask(update)
  document.addEventListener('focusin', update)
  document.addEventListener('focusout', left)
  update()
  return () => {
    document.removeEventListener('focusin', update)
    document.removeEventListener('focusout', left)
  }
}
