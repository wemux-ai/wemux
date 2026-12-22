// [INPUT]: 按 key 提交的异步持久化写任务
// [OUTPUT]: enqueue / flush（保证同 key 顺序与读己所写）
// [POS]: Postgres store 本地写队列
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

export type SerialWriteQueue = {
  enqueue: (key: string, action: () => Promise<unknown>) => Promise<unknown>
  flush: (key?: string) => Promise<void>
}

export const createSerialWriteQueue = (): SerialWriteQueue => {
  const tails = new Map<string, Promise<void>>()

  const enqueue = (key: string, action: () => Promise<unknown>) => {
    const previous = tails.get(key) ?? Promise.resolve()
    const run = previous.then(action)
    const tail = run.then(() => undefined, () => undefined)
    tails.set(key, tail)
    void tail.then(() => {
      if (tails.get(key) === tail) {
        tails.delete(key)
      }
    })
    return run
  }

  const flush = async (key?: string) => {
    if (key !== undefined) {
      await tails.get(key)
      return
    }
    await Promise.all(Array.from(tails.values()))
  }

  return { enqueue, flush }
}
