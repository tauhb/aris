import type { AddressInfo } from 'node:net'
import { WebSocketServer, type WebSocket } from 'ws'

export interface Control {
  url: string
  messages: any[]
  send(msg: object): void
  waitFor(pred: (m: any) => boolean, timeoutMs?: number): Promise<any>
  close(): Promise<void>
}

export async function startControl(): Promise<Control> {
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await new Promise<void>((r) => wss.once('listening', () => r()))
  const messages: any[] = []
  const waiters: Array<{ pred: (m: any) => boolean; resolve: (m: any) => void }> = []
  let socket: WebSocket | undefined
  const pending: string[] = []
  wss.on('connection', (ws) => {
    socket = ws
    for (const p of pending.splice(0)) ws.send(p)
    ws.on('message', (raw) => {
      const m = JSON.parse(String(raw))
      messages.push(m)
      for (const w of [...waiters]) if (w.pred(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m) }
    })
  })
  const { port } = wss.address() as AddressInfo
  return {
    url: `ws://127.0.0.1:${port}`,
    messages,
    send(msg) {
      const s = JSON.stringify(msg)
      if (socket?.readyState === 1) socket.send(s)
      else pending.push(s)
    },
    waitFor(pred, timeoutMs = 60_000) {
      const hit = messages.find(pred)
      if (hit) return Promise.resolve(hit)
      return new Promise((resolve, reject) => {
        const w = { pred, resolve }
        waiters.push(w)
        setTimeout(() => {
          const i = waiters.indexOf(w)
          if (i >= 0) {
            waiters.splice(i, 1)
            reject(new Error(`waitFor timeout; tin cuối: ${JSON.stringify(messages.slice(-5))}`))
          }
        }, timeoutMs)
      })
    },
    close: () => new Promise((r) => { for (const c of wss.clients) c.terminate(); wss.close(() => r()) }),
  }
}
