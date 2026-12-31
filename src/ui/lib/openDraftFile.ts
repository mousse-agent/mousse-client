// Opens a file that still waits in a message box, before it is sent: shown in the app where it can be, else handed to the
// phone's app for its type. A picture opens in the box's own viewer, with its other pictures a swipe away.
import { storeBotFile, openBotFile } from '../bots/saveBotFile'
import { showToast } from '../toast/toastStore'
import { heldFileUrl, holdFileUrl, releaseFileUrl } from './fileUrls'
import { closeOpenedFile, showFileHere, subscribeOpenedFile } from './openedFile'
import { openTypeOf } from './replyFiles'

/** A larger file isn't written out whole just to be looked at: it opens in another app only once it is sent. */
export const OPENED_ELSEWHERE_BYTES = 50 * 1024 * 1024

const notOpened = (message = 'This file couldn’t be opened on this phone.') => { showToast({ key: 'file-viewer', tone: 'error', message }) }

export async function openDraftFile(name: string, file: File): Promise<void> {
  const mimeType = openTypeOf(name, file.type)
  const url = holdFileUrl(file)
  if (url && showFileHere(name, { step: 'ready', size: file.size, mimeType, url })) {
    // Its address is good for as long as it is on screen, also when the file leaves the box meanwhile.
    const stop = subscribeOpenedFile((opened) => {
      if (opened?.file.url === url) return
      stop()
      releaseFileUrl(file)
    })
    return
  }
  if (url) releaseFileUrl(file)
  if (file.size > OPENED_ELSEWHERE_BYTES) return notOpened('This file is too large to open before it is sent.')
  try {
    await openBotFile(await storeBotFile(name, { mime: mimeType, bytes: new Uint8Array(await file.arrayBuffer()) }))
  } catch (error) {
    notOpened(error instanceof Error && error.message ? error.message : undefined)
  }
}
