import { afterEach, describe, expect, it } from 'vitest'
import { isEditable, watchEditingFocus } from '../../src/ui/lib/editingFocus'

afterEach(() => { document.body.innerHTML = '' })

describe('telling the app when a text field has focus', () => {
  it('reports the composer as editing and message text as not', async () => {
    document.body.innerHTML = '<textarea aria-label="Message"></textarea><button>Copy</button><div tabindex="0">words</div>'
    const sent: boolean[] = []
    const stop = watchEditingFocus((editing) => sent.push(editing))
    document.querySelector('textarea')!.focus()
    ;(document.querySelector('[tabindex]') as HTMLElement).focus()
    await Promise.resolve()
    stop()
    expect(sent).toEqual([false, true, false])
    expect(isEditable(document.querySelector('button'))).toBe(false)
    const field = document.createElement('input')
    expect(isEditable(field)).toBe(true)
    field.type = 'checkbox'
    expect(isEditable(field)).toBe(false)
  })
})
