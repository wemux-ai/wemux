declare module 'ws' {
  export type RawData = Buffer | ArrayBuffer | Buffer[]

  export class WebSocket {
    static readonly OPEN: number
    readonly OPEN: number
    readonly readyState: number
    readonly bufferedAmount: number
    readonly protocol: string

    constructor(
      address: string | URL,
      protocols?: string | string[],
      options?: {
        headers?: Record<string, string>
      },
    )

    send(data: string | Uint8Array | Buffer): void
    close(code?: number, reason?: string): void
    terminate(): void
    on(event: 'open', listener: () => void): this
    on(event: 'message', listener: (data: RawData, isBinary: boolean) => void): this
    on(event: 'close', listener: (code: number, reason: Buffer) => void): this
    on(event: 'error', listener: (error: Error) => void): this
    on(event: 'pong', listener: () => void): this
  }

  export class WebSocketServer {
    constructor(options: { noServer?: boolean; port?: number; host?: string })
    readonly clients: Set<WebSocket>
    address(): { port: number } | string | null
    close(callback?: (error?: Error) => void): void
    on(event: 'listening', listener: () => void): this
    on(event: 'connection', listener: (socket: WebSocket, request: import('node:http').IncomingMessage) => void): this
    handleUpgrade(
      request: import('node:http').IncomingMessage,
      socket: import('node:stream').Duplex,
      head: Buffer,
      callback: (client: WebSocket) => void,
    ): void
  }
}
