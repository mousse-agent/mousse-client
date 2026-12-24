import type { BrowserState } from '../../src/connection/browserView'

/** An open browser this phone may use, as the computer tells it. */
export const browserState = (extra: Partial<BrowserState> = {}): BrowserState => ({
  open: true, holder: 'bot', canUse: true, tabId: 't1', tabs: [], tabOperations: ['show', 'new', 'close'], loading: false, hostAsks: [], ...extra,
})

/** The agent asks for a person on `tabId`, the page shown by default. */
export const asking = (reason: string, tabId = 't1'): Pick<BrowserState, 'ask' | 'hostAsks'> => {
  const ask = { tabId, requestId: `ask-${tabId}` }
  return { ask, hostAsks: [{ ...ask, reason }] }
}
