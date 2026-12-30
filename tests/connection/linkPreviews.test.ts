// Which links show a preview and what is asked about them, by the table the desktop holds too; and the ask itself.
import { expect, it, vi } from 'vitest'
import vectors from '../../test-vectors/link-previews.json'
import { copiedLinkText, previewLinkIn, previewLinkOf, textBesidePreview, withoutLinkPreviews } from '../../src/connection/linkPreview'
import { SessionLinkPreviews } from '../../src/connection/linkPreviews'

it.each(vectors.links)('$typed', ({ typed, address, tall }) => {
  const found = previewLinkOf(typed)
  expect(found?.address ?? null).toBe(address)
  if (address) expect(found!.tall).toBe(tall)
})

it.each(vectors.messages)('$text', ({ text, link, words, dismissed }) => {
  const found = previewLinkIn(text)
  expect(found?.url ?? null).toBe(link)
  if (found) expect(textBesidePreview(text, found)).toBe(words)
  expect(withoutLinkPreviews(text)).toBe(dismissed)
  expect(previewLinkIn(dismissed)).toBeNull()
  if (link) expect(copiedLinkText(dismissed)).toBe(text)
})

const address = 'https://www.youtube.com/watch?v=AbCdEfGhI_1'
const image = { mime: 'image/webp', width: 640, height: 360, data: 'AAAA' }

it('asks the computer about the address alone, and shows only a preview’s own fields', async () => {
  const rpc = vi.fn(async (method: string): Promise<unknown> => (method === 'net.info' ? { remote: ['links.preview'] } : { preview: { site: 'youtube', title: 'A garden', video: true, image, html: '<iframe>' } }))
  const previews = new SessionLinkPreviews(rpc)
  expect(await previews.read(address)).toEqual({ site: 'youtube', title: 'A garden', video: true, image })
  await previews.read(address)
  expect(rpc.mock.calls).toEqual([['net.info', {}], ['links.preview', { url: address }], ['links.preview', { url: address }]])
})

it('asks an older computer, which offers none, only what it offers', async () => {
  const rpc = vi.fn(async () => ({ remote: ['threads.list'] }))
  const previews = new SessionLinkPreviews(rpc)
  expect(await previews.read(address)).toBeNull()
  expect(await previews.read(address)).toBeNull()
  expect(rpc).toHaveBeenCalledTimes(1)
})
