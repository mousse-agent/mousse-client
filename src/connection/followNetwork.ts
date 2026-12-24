type Status = { connected: boolean; connectionType: string }

/** A handoff can report loss just before the replacement network arrives.
 * Wait briefly on loss so the new socket is opened once, on the new network. */
export function followNetwork(redial: () => void) {
  let last: string | undefined
  let loss: ReturnType<typeof setTimeout> | undefined
  const key = (status: Status) => status.connected ? status.connectionType : 'disconnected'
  return {
    seed(status: Status) {
      last ??= key(status)
    },
    /** Another network, perhaps of the same kind: the next status counts as a change. After a loss it does anyway. */
    replaced() {
      if (last !== 'disconnected') last = 'replaced'
    },
    changed(status: Status) {
      const next = key(status)
      if (last === next) return
      last = next
      clearTimeout(loss)
      if (status.connected) redial()
      else loss = setTimeout(redial, 750)
    },
  }
}
