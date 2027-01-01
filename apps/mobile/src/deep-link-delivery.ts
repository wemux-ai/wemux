// [INPUT]: Platform deep-link sources (initial URL, runtime URL events) and WebView injection callback
// [OUTPUT]: Deep-link coordinator with one listener, one initial-URL read and a readiness-gated queue
// [POS]: Mobile shell deep-link delivery state machine shared with App.tsx; no React Native imports so it is unit-testable
// [PROTOCOL]: Update this header on change, then check AGENTS.md

export type DeepLinkDeliveryOptions = {
  getInitialURL: () => Promise<string | null>
  addUrlListener: (listener: (url: string) => void) => () => void
  inject: (urls: string[]) => void
}

export type DeepLinkDelivery = {
  start: () => void
  stop: () => void
  setWebReady: (ready: boolean) => void
  takePending: () => string[]
  /** Deliver a validated in-app route (for example from a notification click) through the same queue. */
  receive: (url: string) => void
}

export const createDeepLinkDelivery = ({
  getInitialURL,
  addUrlListener,
  inject,
}: DeepLinkDeliveryOptions): DeepLinkDelivery => {
  const pending: string[] = []
  let webReady = false
  let running = false
  let unsubscribe: (() => void) | null = null
  let initialUrlState: 'idle' | 'loading' | 'ready' = 'idle'
  let initialUrl: string | null = null
  let initialUrlDelivered = false

  const receive = (url: string) => {
    if (!running || !url) return
    if (!webReady) {
      pending.push(url)
      return
    }
    inject([url])
  }

  const flushPending = () => {
    if (!webReady || pending.length === 0) return
    inject(pending.splice(0))
  }

  const deliverInitialUrl = () => {
    if (!running || initialUrlState !== 'ready' || initialUrlDelivered) return
    initialUrlDelivered = true
    if (initialUrl) receive(initialUrl)
  }

  const start = () => {
    if (running) return
    running = true
    if (!unsubscribe) {
      unsubscribe = addUrlListener(receive)
    }
    if (initialUrlState === 'idle') {
      initialUrlState = 'loading'
      void getInitialURL().then(
        (url) => {
          initialUrl = url
          initialUrlState = 'ready'
          deliverInitialUrl()
        },
        () => {
          initialUrl = null
          initialUrlState = 'ready'
          deliverInitialUrl()
        },
      )
    } else {
      deliverInitialUrl()
    }
  }

  const stop = () => {
    if (!running) return
    running = false
    unsubscribe?.()
    unsubscribe = null
  }

  const setWebReady = (ready: boolean) => {
    webReady = ready
    if (ready) flushPending()
  }

  return {
    start,
    stop,
    setWebReady,
    takePending: () => pending.splice(0),
    receive: (url: string) => {
      receive(url)
    },
  }
}
