import assert from 'node:assert/strict'
import net from 'node:net'
import { test } from 'node:test'
import { FaultProxy } from './fault-proxy.mjs'

/** An echo server standing in for the computer: it answers each chunk with `ok:<chunk>`. */
async function computer(t) {
  const sockets = new Set()
  const server = net.createServer((socket) => {
    sockets.add(socket)
    socket.on('data', (chunk) => socket.write(`ok:${chunk}`))
    socket.on('error', () => {})
    socket.on('close', () => sockets.delete(socket))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { for (const socket of sockets) socket.destroy(); server.close() })
  return { host: '127.0.0.1', port: server.address().port, sockets }
}

async function setup(t) {
  const target = await computer(t)
  const proxy = new FaultProxy({ target })
  const address = await proxy.listen()
  t.after(() => proxy.close())
  const phone = net.connect(address.port, address.host)
  phone.setEncoding('utf8')
  phone.on('error', () => {})
  t.after(() => phone.destroy())
  await new Promise((resolve) => phone.once('connect', resolve))
  const heard = []
  phone.on('data', (text) => heard.push(text))
  const closed = new Promise((resolve) => phone.once('close', resolve))
  return { proxy, phone, heard, closed, target }
}

const until = async (check, ms = 2000) => {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 50))

test('passes bytes both ways untouched', async (t) => {
  const { phone, heard, proxy } = await setup(t)
  phone.write('a')
  await until(() => heard.join('') === 'ok:a')
  assert.deepEqual([proxy.counts.up, proxy.counts.down], [1, 4])
})

test('a held answer waits, and arrives in order once released', async (t) => {
  const { phone, heard, proxy } = await setup(t)
  proxy.hold('down')
  phone.write('1')
  await until(() => proxy.waiting('down') === 4)
  phone.write('2')
  await until(() => proxy.waiting('down') === 8)
  assert.deepEqual(heard, [])
  proxy.release('down')
  await until(() => heard.join('') === 'ok:1ok:2')
})

test('a held request never reaches the computer until released', async (t) => {
  const { phone, heard, proxy } = await setup(t)
  proxy.hold('up')
  phone.write('x')
  await until(() => proxy.waiting('up') === 1)
  await settle()
  assert.equal(proxy.counts.up, 0)
  assert.deepEqual(heard, [])
  proxy.release('up')
  await until(() => heard.join('') === 'ok:x')
})

test('a dropped answer is lost, while the connection stays up and later answers pass again', async (t) => {
  const { phone, heard, proxy } = await setup(t)
  proxy.hold('down')
  phone.write('lost')
  await until(() => proxy.waiting('down') > 0)
  proxy.drop('down')
  assert.equal(proxy.waiting('down'), 0)
  phone.write('also-lost')
  await until(() => proxy.counts.dropped === 'ok:lost'.length + 'ok:also-lost'.length)
  proxy.release('down')
  phone.write('kept')
  await until(() => heard.join('') === 'ok:kept')
  assert.equal(proxy.open, 1)
})

test('a cut closes the open connection and loses what waits; a new connection still goes through', async (t) => {
  const { phone, proxy, closed, target } = await setup(t)
  proxy.hold('up')
  phone.write('never')
  await until(() => proxy.waiting('up') === 'never'.length)
  proxy.cut()
  await closed
  assert.equal(proxy.open, 0)
  assert.equal(proxy.waiting('up'), 0)
  proxy.release('up')
  const again = net.connect(proxy.port, '127.0.0.1')
  t.after(() => again.destroy())
  again.setEncoding('utf8')
  const text = await new Promise((resolve) => { again.on('data', resolve); again.write('back') })
  assert.equal(text, 'ok:back')
  assert.equal(target.sockets.size >= 1, true)
})

test('while refusing, new connections close at once; afterwards they are taken again', async (t) => {
  const target = await computer(t)
  const proxy = new FaultProxy({ target })
  const { port } = await proxy.listen()
  t.after(() => proxy.close())
  proxy.refuse(true)
  const refused = net.connect(port, '127.0.0.1')
  refused.on('error', () => {})
  await new Promise((resolve) => refused.once('close', resolve))
  assert.equal(proxy.counts.connections, 0)
  proxy.refuse(false)
  const taken = net.connect(port, '127.0.0.1')
  t.after(() => taken.destroy())
  await new Promise((resolve) => taken.once('connect', resolve))
  await until(() => proxy.open === 1)
})

test('the computer going away closes the phone side too', async (t) => {
  const { proxy, closed, target } = await setup(t)
  await until(() => target.sockets.size === 1)
  for (const socket of target.sockets) socket.destroy()
  await closed
  assert.equal(proxy.open, 0)
})

test('an unknown direction is refused', async (t) => {
  const target = await computer(t)
  const proxy = new FaultProxy({ target })
  assert.throws(() => proxy.hold('sideways'), /Unknown direction/)
})
