// A TCP relay between the phone and its computer, for the joint check. The link between them is encrypted end to end,
// so this never reads or changes a byte: it only holds, drops or cuts the traffic, one direction at a time.
//
// - `hold(direction)`: bytes in that direction wait here. `release(direction)` sends them on, in order.
// - `drop(direction)`: what waits is thrown away, and later bytes in that direction too, until `release`. The connection
//   stays up, so the side that sent them believes they went: this is how an answer is lost.
// - `cut()`: every open connection is closed at once, as when the network goes away. New ones are still taken.
// - `refuse(true)`: new connections are closed as they come, as when the computer can't be reached.
//
// Directions: 'up' is phone to computer, 'down' is computer to phone.
import net from 'node:net'

const DIRECTIONS = ['up', 'down']

export class FaultProxy {
  /** @param {{ target: { host: string, port: number }, host?: string, port?: number }} options */
  constructor({ target, host = '127.0.0.1', port = 0 }) {
    this.target = target
    this.host = host
    this.port = port
    /** @type {Set<Pair>} */
    this.pairs = new Set()
    /** @type {Record<string, 'pass' | 'hold' | 'drop'>} */
    this.modes = { up: 'pass', down: 'pass' }
    this.refusing = false
    /** Bytes that went through, each way, for the step log. */
    this.counts = { up: 0, down: 0, dropped: 0, connections: 0 }
    this.server = net.createServer((socket) => this.accept(socket))
  }

  /** @returns {Promise<{ host: string, port: number }>} */
  listen() {
    return new Promise((resolve, reject) => {
      this.server.once('error', reject)
      this.server.listen(this.port, this.host, () => {
        this.server.off('error', reject)
        const address = /** @type {net.AddressInfo} */ (this.server.address())
        this.port = address.port
        resolve({ host: this.host, port: address.port })
      })
    })
  }

  accept(phone) {
    if (this.refusing) return phone.destroy()
    this.counts.connections++
    const computer = net.connect(this.target.port, this.target.host)
    const pair = new Pair(this, phone, computer)
    this.pairs.add(pair)
  }

  hold(direction) { this.set(direction, 'hold') }

  drop(direction) {
    this.set(direction, 'drop')
    for (const pair of this.pairs) pair.discard(direction)
  }

  release(direction) {
    this.set(direction, 'pass')
    for (const pair of this.pairs) pair.flush(direction)
  }

  refuse(on) { this.refusing = !!on }

  /** Closes every open connection. What waits here is lost with them. */
  cut() {
    for (const pair of [...this.pairs]) pair.close()
  }

  /** How many bytes wait here in `direction`, over all connections. */
  waiting(direction) {
    let total = 0
    for (const pair of this.pairs) total += pair.queues[direction].reduce((sum, chunk) => sum + chunk.length, 0)
    return total
  }

  get open() { return this.pairs.size }

  set(direction, mode) {
    if (!DIRECTIONS.includes(direction)) throw new Error(`Unknown direction: ${direction}`)
    this.modes[direction] = mode
  }

  async close() {
    this.cut()
    await new Promise((resolve) => this.server.close(() => resolve()))
  }
}

class Pair {
  constructor(proxy, phone, computer) {
    this.proxy = proxy
    this.ends = { up: computer, down: phone }
    /** @type {Record<string, Buffer[]>} */
    this.queues = { up: [], down: [] }
    this.closed = false
    phone.on('data', (chunk) => this.carry('up', chunk))
    computer.on('data', (chunk) => this.carry('down', chunk))
    for (const socket of [phone, computer]) {
      socket.on('error', () => this.close())
      socket.on('close', () => this.close())
    }
  }

  carry(direction, chunk) {
    const mode = this.proxy.modes[direction]
    if (mode === 'drop') { this.proxy.counts.dropped += chunk.length; return }
    if (mode === 'hold' || this.queues[direction].length) { this.queues[direction].push(chunk); return }
    this.write(direction, chunk)
  }

  write(direction, chunk) {
    if (this.closed) return
    this.proxy.counts[direction] += chunk.length
    this.ends[direction].write(chunk)
  }

  flush(direction) {
    const queue = this.queues[direction]
    this.queues[direction] = []
    for (const chunk of queue) this.write(direction, chunk)
  }

  discard(direction) {
    for (const chunk of this.queues[direction]) this.proxy.counts.dropped += chunk.length
    this.queues[direction] = []
  }

  close() {
    if (this.closed) return
    this.closed = true
    this.queues = { up: [], down: [] }
    for (const socket of Object.values(this.ends)) socket.destroy()
    this.proxy.pairs.delete(this)
  }
}
