// Save and Share for a picture shown over the whole screen.
import { Download, Share } from '../components/icons'
import type { GalleryImage, ImageAction } from '../timeline/ImageLightbox'
import { showToast } from '../toast/toastStore'
import type { ReadyFile } from './openedFile'
import { savePicture, savesPictures, shareReplyFile } from './replyFiles'

/** `read` gives the picture shown as a file on the phone, or nothing when that was stopped. */
export function pictureActions(read: (image: GalleryImage) => Promise<{ name: string; file: ReadyFile } | undefined>): ImageAction[] {
  // One at a time: a second tap meanwhile would save it twice.
  let busy = false
  const act = (key: string, failed: string, use: (name: string, file: ReadyFile) => Promise<void>) => (image: GalleryImage) => {
    if (busy) return
    busy = true
    void read(image).then(it => it && use(it.name, it.file)).catch(() => showToast({ key, tone: 'error', message: failed })).finally(() => { busy = false })
  }
  return [
    ...(savesPictures() ? [{ label: 'Save', icon: Download, run: act('save', 'Could not save', async (name, file) => { if (await savePicture(name, file)) showToast({ key: 'save', message: 'Picture saved' }) }) }] : []),
    { label: 'Share', icon: Share, run: act('share', 'Could not share', shareReplyFile) },
  ]
}
