/**
 * [INPUT]: Main-chat background runner + optional HTTP request abort signal.
 * [OUTPUT]: Detached SSE Response whose runner survives client disconnect and still runs onFinally.
 * [POS]: HTTP/SSE transport boundary for main-chat streaming; execution lifecycle is owned by runtime state.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */

export type MainChatSseSendEvent = (data: Record<string, unknown>) => void

export const createDetachedMainChatSseResponse = (params: {
  run: (sendEvent: MainChatSseSendEvent) => Promise<void> | void
  requestSignal?: AbortSignal
  onFinally?: () => Promise<void> | void
  headers?: Record<string, string>
}) => {
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null
  let detached = false
  let finished = false

  const sendEvent: MainChatSseSendEvent = (data) => {
    if (detached || finished || !controller) {
      return
    }
    try {
      controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(data)}\n\n`))
    } catch {
      detached = true
    }
  }

  const handleRequestAbort = () => {
    detached = true
  }

  if (params.requestSignal) {
    if (params.requestSignal.aborted) {
      detached = true
    } else {
      params.requestSignal.addEventListener('abort', handleRequestAbort, { once: true })
    }
  }

  const stream = new ReadableStream<Uint8Array>({
    start(streamController) {
      controller = streamController
    },
    cancel() {
      detached = true
    },
  })

  const runDetached = async () => {
    try {
      await params.run(sendEvent)
    } catch (error) {
      console.error('[main-chat-sse] background run failed', error)
      sendEvent({
        type: 'error',
        content: error instanceof Error ? error.message : '未知错误',
      })
    } finally {
      if (params.requestSignal) {
        params.requestSignal.removeEventListener('abort', handleRequestAbort)
      }
      try {
        await params.onFinally?.()
      } catch (error) {
        console.error('[main-chat-sse] onFinally failed', error)
      }
      finished = true
      if (!detached && controller) {
        try {
          controller.close()
        } catch {
          detached = true
        }
      }
    }
  }

  void runDetached()

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      ...(params.headers ?? {}),
    },
  })
}
