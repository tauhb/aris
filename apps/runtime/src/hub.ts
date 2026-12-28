import type { AddressInfo } from 'node:net'
import { WebSocketServer, type WebSocket } from 'ws'

type Msg = { type: string; [k: string]: unknown }

export class RunnerHub {
  private wss!: WebSocketServer
  private conns = new Map<string, WebSocket>()
  private waiters: Array<{ scopeId: string; pred: (m: Msg) => boolean; resolve: (m: Msg) => void }> = []
  url = ''

  /**
   * `conn` định danh kết nối đã gửi tin / vừa đóng. Runner khởi động lại thì kết nối cũ bị thay (và đóng sau đó): onClose vẫn báo cho kết nối cũ,
   * người nghe dùng `conn` để chỉ dọn phần của nó, không đụng phần của kết nối mới cùng scope.
   */
  constructor(private verify: (scopeId: string, token: string) => Promise<boolean>, private onMessage: (scopeId: string, m: Msg, conn: object) => void, private onClose?: (scopeId: string, conn: object) => void) {}

  async listen(): Promise<void> {
    this.wss = new WebSocketServer({ host: '127.0.0.1', port: 0 })
    await new Promise<void>((r) => this.wss.once('listening', () => r()))
    this.url = `ws://127.0.0.1:${(this.wss.address() as AddressInfo).port}`
    this.wss.on('connection', (ws) => {
      let scopeId: string | undefined
      ws.on('message', async (raw) => {
        // Handler async không ai chờ: ném ở đây là unhandled rejection, sập cả runtime. Một tin hỏng chỉ được làm mất chính tin đó.
        try {
          const m = JSON.parse(String(raw)) as Msg
          if (!scopeId) {
            if (m.type !== 'hello' || !(await this.verify(String(m.scopeId), String(m.token)))) return ws.close(4401, 'unauthorized')
            scopeId = String(m.scopeId)
            this.conns.get(scopeId)?.terminate()
            this.conns.set(scopeId, ws)
          }
          for (const w of [...this.waiters]) if (w.scopeId === scopeId && w.pred(m)) { this.waiters.splice(this.waiters.indexOf(w), 1); w.resolve(m) }
          this.onMessage(scopeId, m, ws)
        } catch (e) { console.error(`[hub] lỗi xử lý tin của runner ${scopeId ?? '(chưa hello)'}:`, (e as Error).message) }
      })
      ws.on('close', () => {
        if (!scopeId) return
        if (this.conns.get(scopeId) === ws) this.conns.delete(scopeId)
        this.onClose?.(scopeId, ws)
      })
    })
  }

  /** `conn` vẫn là kết nối đang mở của scope. */
  current(scopeId: string, conn: object) { return this.conns.get(scopeId) === conn }

  connected(scopeId: string) { return this.conns.get(scopeId)?.readyState === 1 }

  send(scopeId: string, m: Msg): boolean {
    const ws = this.conns.get(scopeId)
    if (ws?.readyState !== 1) return false
    ws.send(JSON.stringify(m)); return true
  }

  waitFor(scopeId: string, pred: (m: Msg) => boolean, timeoutMs: number): Promise<Msg> {
    return new Promise((resolve, reject) => {
      const w = { scopeId, pred, resolve }
      this.waiters.push(w)
      setTimeout(() => {
        const i = this.waiters.indexOf(w)
        if (i >= 0) { this.waiters.splice(i, 1); reject(new Error(`hub: hết giờ chờ ${scopeId}`)) }
      }, timeoutMs).unref()
    })
  }

  close() { for (const c of this.wss.clients) c.terminate(); return new Promise<void>((r) => this.wss.close(() => r())) }
}
