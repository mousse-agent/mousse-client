// The previews of links in messages, read from the connected computer (`links.preview`, desktop
// src/mms/linkPreviews): it asks the site and keeps the answer, so the phone never contacts the site itself.
import { asLinkPreview, LINK_PREVIEW_METHOD, type LinkPreview } from './linkPreview'

export interface LinkPreviewsApi {
  /** The preview of the link at `address`; null when it has none, or the computer offers none. Throws when it can't be asked. */
  read(address: string): Promise<LinkPreview | null>
}

type Rpc = (method: string, params: Record<string, unknown>) => Promise<unknown>
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

export class SessionLinkPreviews implements LinkPreviewsApi {
  private offered?: Promise<boolean>

  constructor(private readonly rpc: Rpc) {}

  private offers(): Promise<boolean> {
    this.offered ??= this.rpc('net.info', {}).then(
      (info) => isObject(info) && Array.isArray(info.remote) && info.remote.includes(LINK_PREVIEW_METHOD),
      (error: unknown) => {
        this.offered = undefined
        throw error
      },
    )
    return this.offered
  }

  async read(address: string): Promise<LinkPreview | null> {
    if (!(await this.offers())) return null
    const answer = await this.rpc(LINK_PREVIEW_METHOD, { url: address })
    return asLinkPreview(isObject(answer) ? answer.preview : undefined)
  }
}
