// Talks to the running Mousse service of the .387 command-line build, as its own CLI does.
import { connectDaemonClient } from './daemonClient'
async function main(): Promise<void> {
  const [homeDir, method, params] = process.argv.slice(2)
  const service = await connectDaemonClient({ homeDir, disableAutoStart: true, requestTimeoutMs: 60_000 })
  try {
    console.log(JSON.stringify(await service.request(method!, JSON.parse(params ?? '{}'))))
  } finally {
    await service.close()
  }
}
main().then(() => process.exit(0), (error) => { console.error(String(error?.stack ?? error)); process.exit(1) })
