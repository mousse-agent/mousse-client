import { afterEach, describe, expect, it, vi } from 'vitest'
import { APPLET_EVENT, appletDocument } from '../../src/ui/applets/appletDocument'
import { APPLET_ICON_ALIASES, APPLET_ICON_GEOMETRY } from '../../src/ui/applets/appletIcons'

/** Runs an applet's real document in a frame, collecting what it posts to the app. */
async function run(source: { html?: string; js: string }) {
  const events: Array<{ type: string; payload: unknown }> = []
  const listen = (event: MessageEvent) => {
    const raw = event.data?.[APPLET_EVENT]
    if (typeof raw === 'string') events.push(JSON.parse(raw))
  }
  window.addEventListener('message', listen)
  const frame = document.body.appendChild(document.createElement('iframe'))
  const page = frame.contentWindow as Window & typeof globalThis
  page.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  page.document.open()
  // Without its styles: jsdom cannot read them, and nothing here depends on them.
  page.document.write(appletDocument({ html: source.html ?? '', css: '', js: source.js }).replace(/<style[\s\S]*?<\/style>/g, ''))
  page.document.close()
  await vi.waitFor(() => expect(events.some((event) => event.type === 'ready')).toBe(true))
  window.removeEventListener('message', listen)
  return { page, errors: events.filter((event) => event.type === 'error').map((event) => event.payload) }
}

afterEach(() => document.body.replaceChildren())

describe('applet document', () => {
  it('draws every icon name agents are told about', async () => {
    // The names in the desktop's applet guidance, which every agent reads.
    const names = ('plus, x, check, info, alert-triangle, search, settings, refresh-cw, download, copy, edit, save, trash-2, play, pause, clock, gauge, users, user, folder, file-text, arrow-up-right, arrow-down, chevron-down, external-link, ' +
      'microphone, send, stop, square, minus, more-horizontal, chevron-left, chevron-right, chevron-up, arrow-left, arrow-right, arrow-up, home, image, upload, link, paperclip, eye, lock, bell, message, star, moon, volume, undo, redo').split(', ')
    expect(Object.keys(APPLET_ICON_GEOMETRY).sort()).toEqual([...names].sort())
    for (const [alias, name] of Object.entries(APPLET_ICON_ALIASES)) expect(names, alias).toContain(name)
    const { page, errors } = await run({
      js: `for(const name of ${JSON.stringify([...names, 'ChevronRight', 'trash', 'Close'])})document.body.appendChild(window.mousseApplet.icon(name))`,
    })
    expect(errors).toEqual([])
    const drawn = [...page.document.querySelectorAll('svg')].map((svg) => svg.getAttribute('data-mousse-icon-name'))
    expect(drawn).toEqual([...names, 'chevron-right', 'trash-2', 'x'])
  })

  it('draws a dotted circle for a name it does not know, and the applet keeps running', async () => {
    const { page, errors } = await run({
      html: '<span id="tag" data-mousse-icon="no-such-icon"></span><p id="after"></p>',
      js: "for(const name of ['no-such-icon','constructor',undefined])document.body.appendChild(window.mousseApplet.icon(name));document.getElementById('after').textContent='still running'",
    })
    expect(errors).toEqual([])
    expect(page.document.getElementById('after')!.textContent).toBe('still running')
    expect(page.document.querySelector('#tag svg')!.getAttribute('data-mousse-icon-name')).toBe('missing')
    const circles = [...page.document.querySelectorAll('body > svg[data-mousse-icon-name="missing"] circle')]
    expect(circles.map((circle) => circle.getAttribute('stroke-dasharray'))).toEqual(['2 3', '2 3', '2 3'])
  })

  it('reports real errors, but not the harmless ResizeObserver notice', async () => {
    const { errors } = await run({
      js: "for(const message of ['ResizeObserver loop completed with undelivered notifications.','x is not defined'])dispatchEvent(new ErrorEvent('error',{message}))",
    })
    expect(errors).toEqual(['x is not defined'])
  })
})
