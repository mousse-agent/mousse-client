// A bot's chat followed without a computer, for the dev preview and tests: its newest page stands for the live view's
// whole state, read again each time the bots change.
import { BotGoneError, BotsNotSharedError, type BotChatPage, type ComputerBots } from '../../connection/bots'
import { FollowedBot, REJOIN_BOT_MESSAGES } from '../../connection/followedBot'
import { NetError } from '../../net/errors'

const followed = new Set<() => Promise<void>>()

/** `ComputerBots.follow` over the object's own `chat`. */
export const fakeFollow: Pick<ComputerBots, 'follow'> & ThisType<ComputerBots> = {
  follow(botId, onChat) {
    const model = new FollowedBot(botId, this.saved, (beforeSeq) => this.chat(botId, { beforeSeq, limit: REJOIN_BOT_MESSAGES }), (page) => page as BotChatPage)
    const read = async () => {
      try {
        const page = await this.chat(botId, { limit: 50 })
        // As a view that was let go of, it hears nothing more.
        if (followed.has(read)) model.apply({ full: { page }, at: { run: 'fake', seq: 0 } })
      } catch (error) {
        if (!followed.has(read)) return
        const code = error instanceof BotsNotSharedError ? 'forbidden' : error instanceof BotGoneError ? 'stream_unknown' : undefined
        model.changed(code ? 'refused' : 'catching_up', new NetError(code ?? 'internal'))
      }
    }
    const stop = model.add(onChat)
    followed.add(read)
    void read()
    return {
      loadOlder: (older) => model.loadOlder(older),
      put: (messages) => model.put(messages),
      retry: () => void read(),
      release() {
        followed.delete(read)
        stop()
        model.left()
      },
    }
  },
}

/** Brings every followed chat what its computer has now. */
export const refreshChats = async (): Promise<void> => {
  await Promise.all([...followed].map((read) => read()))
}
