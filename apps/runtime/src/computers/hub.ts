import { randomUUID } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { WebSocketServer, type WebSocket } from 'ws'

export class HandError extends Error {
  constructor(public code: string, message: string) { super(message); this.name = 'HandError' }
}
/** Kết quả kiểm máy: 4401 token sai, 4403 đã thu hồi, 4423 chủ máy tạm ngắt, 4424 space tắt loại máy. */
export type Verdict = { ok: true } | { ok: false; code: 4401 | 4403 | 4423 | 4424 }
const REASON: Record<number, string> = { 4401: 'unauthorized', 4403: 'máy đã bị thu hồi', 4423: 'máy đang tạm ngắt', 4424: 'space đã tắt loại máy này' }
export interface HandHello { machineId: string; version: string; os: string; arch: string; caps: string[]; /** thư mục làm việc thật của máy ngoài */ root?: string }

interface Pending { resolve(v: unknown): void; reject(e: Error): void; timer: NodeJS.Timeout }
interface StreamSub { onData(b: Buffer): void; onEnd(): void }
interface Conn { ws: WebSocket; hello: HandHello; pending: Map<string, Pending>; alive: boolean; missed: number; streams: Map<number, StreamSub> }

/** Luồng nhị phân (VNC, PTY) mở trên máy, chuyển qua kết nối của aris-hand. */
export interface HandStream {
  id: number
  /** Thư mục làm việc trên máy, chỉ luồng CLI có. */
  cwd?: string
  write(b: Buffer): void
  resize(cols: number, rows: number): Promise<void>
  close(): void
  onData(cb: (b: Buffer) => void): void
  onEnd(cb: () => void): void
}

/** Grace cho phép máy trả lời muộn hơn timeout của lệnh một chút (máy tự huỷ lệnh khi hết giờ). */
const GRACE_MS = 5000

export class ComputerHub {
  private wss!: WebSocketServer
  private conns = new Map<string, Conn>()
  private waiters = new Map<string, Array<() => void>>()
  private beat?: NodeJS.Timeout
  url = ''

  constructor(private o: { verify(machineId: string, token: string): Promise<boolean | Verdict>; listen: string; heartbeatMs?: number; onState?(machineId: string, online: boolean): void }) {}

  async listen(): Promise<void> {
    const [host, port] = this.o.listen.split(':')
    this.wss = new WebSocketServer({ host, port: Number(port), maxPayload: 16 << 20 })
    await new Promise<void>((r) => this.wss.once('listening', () => r()))
    const addr = this.wss.address() as AddressInfo
    this.url = `ws://${host}:${addr.port}`
    this.wss.on('connection', (ws) => this.handle(ws))
    const every = this.o.heartbeatMs ?? 10_000
    this.beat = setInterval(() => {
      for (const [id, c] of this.conns) {
        if (!c.alive && ++c.missed >= 2) { c.ws.terminate(); this.drop(id, c); continue }
        c.alive = false
        c.ws.ping()
      }
    }, every)
    this.beat.unref()
  }

  /** Nhận một kết nối aris-hand (cổng hub hoặc `/internal/hand` qua API). */
  handle(ws: WebSocket) {
    let machineId: string | undefined
    const helloTimer = setTimeout(() => ws.close(4400, 'thiếu hello'), 10_000)
    ws.on('pong', () => { const c = machineId && this.conns.get(machineId); if (c) { c.alive = true; c.missed = 0 } })
    ws.on('message', async (raw, isBinary) => {
      if (isBinary) {
        const buf = raw as Buffer
        const c = machineId && this.conns.get(machineId)
        if (c && buf.length >= 4) c.streams.get(buf.readUInt32BE(0))?.onData(buf.subarray(4))
        return
      }
      let m: any
      try { m = JSON.parse(String(raw)) } catch { return }
      if (!machineId) {
        if (m.t !== 'hello' || typeof m.machineId !== 'string') return ws.close(4401, 'unauthorized')
        let r: Awaited<ReturnType<typeof this.o.verify>>
        // Mất DB: đóng để aris-hand thử lại; lỗi lọt ra khỏi handler sẽ làm sập runtime.
        try { r = await this.o.verify(m.machineId, String(m.token ?? '')) } catch (e) {
          console.error('[hub máy] không tra được máy:', (e as Error).message)
          return ws.close(1011, 'thử lại sau')
        }
        const v: Verdict = typeof r === 'boolean' ? (r ? { ok: true } : { ok: false, code: 4401 }) : r
        if (!v.ok) return ws.close(v.code, REASON[v.code])
        clearTimeout(helloTimer)
        machineId = m.machineId as string
        const old = this.conns.get(machineId)
        if (old) { old.ws.close(4409, 'kết nối mới thay thế'); this.drop(machineId, old) }
        const hello: HandHello = { machineId, version: String(m.version ?? ''), os: String(m.os ?? ''), arch: String(m.arch ?? ''), caps: Array.isArray(m.caps) ? m.caps.map(String) : [], ...(typeof m.root === 'string' && m.root ? { root: m.root } : {}) }
        this.conns.set(machineId, { ws, hello, pending: new Map(), alive: true, missed: 0, streams: new Map() })
        ws.send(JSON.stringify({ t: 'welcome', heartbeatMs: this.o.heartbeatMs ?? 10_000 }))
        for (const w of this.waiters.get(machineId) ?? []) w()
        this.waiters.delete(machineId)
        this.o.onState?.(machineId, true)
        return
      }
      if (m.t === 'stream.end') {
        const c = this.conns.get(machineId)
        const sub = c?.streams.get(Number(m.id))
        if (c && sub) { c.streams.delete(Number(m.id)); sub.onEnd() }
        return
      }
      if (m.t !== 'result') return
      const c = this.conns.get(machineId)
      const p = c?.pending.get(String(m.id))
      if (!c || !p) return
      c.pending.delete(String(m.id)); clearTimeout(p.timer)
      if (m.ok) p.resolve(m.result)
      else p.reject(new HandError(String(m.error?.code ?? 'INTERNAL'), String(m.error?.message ?? 'lỗi không rõ')))
    })
    ws.on('close', () => { clearTimeout(helloTimer); const c = machineId && this.conns.get(machineId); if (c && c.ws === ws) this.drop(machineId!, c) })
  }

  /** Bỏ kết nối: mọi lệnh đang chờ của máy lỗi MACHINE_LOST ngay. */
  private drop(machineId: string, c: Conn) {
    if (this.conns.get(machineId) === c) this.conns.delete(machineId)
    for (const [, p] of c.pending) { clearTimeout(p.timer); p.reject(new HandError('MACHINE_LOST', 'máy tính mất kết nối giữa chừng')) }
    c.pending.clear()
    for (const [, sub] of c.streams) sub.onEnd()
    c.streams.clear()
    this.o.onState?.(machineId, false)
  }

  online(machineId: string) { return this.conns.get(machineId)?.ws.readyState === 1 }
  info(machineId: string) { return this.conns.get(machineId)?.hello }

  waitOnline(machineId: string, ms: number): Promise<void> {
    if (this.online(machineId)) return Promise.resolve()
    return new Promise((resolve, reject) => {
      const done = () => { clearTimeout(t); resolve() }
      const t = setTimeout(() => {
        this.waiters.set(machineId, (this.waiters.get(machineId) ?? []).filter((w) => w !== done))
        reject(new HandError('MACHINE_OFFLINE', `máy ${machineId} không kết nối sau ${ms} ms`))
      }, ms)
      this.waiters.set(machineId, [...(this.waiters.get(machineId) ?? []), done])
    })
  }

  /**
   * signal: abort thì gửi `{t:'cancel', id}` xuống máy (nếu còn nối) để máy giết lệnh, rồi reject CANCELLED ngay.
   * Máy bản cũ bỏ qua frame lạ nên lệnh có thể chạy tiếp tới hết giờ, nhưng lời gọi ở đây vẫn trả ngay.
   */
  call<T>(machineId: string, method: string, params: unknown, timeoutMs: number, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) return Promise.reject(new HandError('CANCELLED', `lệnh ${method} đã bị huỷ trước khi gửi`))
    const c = this.conns.get(machineId)
    if (c?.ws.readyState !== 1) return Promise.reject(new HandError('MACHINE_OFFLINE', 'máy tính chưa kết nối'))
    const id = randomUUID()
    return new Promise<T>((resolve, reject) => {
      let off = () => {}
      const timer = setTimeout(() => { off(); c.pending.delete(id); reject(new HandError('TIMEOUT', `lệnh ${method} quá ${timeoutMs} ms`)) }, timeoutMs + (timeoutMs >= GRACE_MS ? GRACE_MS : 0))
      // resolve/reject của lời gọi đều gỡ listener signal; kết quả đến muộn không còn pending nên bị bỏ qua.
      const p: Pending = {
        resolve: (v) => { off(); resolve(v as T) },
        reject: (e) => { off(); reject(e) },
        timer,
      }
      c.pending.set(id, p)
      if (signal) {
        const onAbort = () => {
          if (c.pending.get(id) !== p) return
          c.pending.delete(id); clearTimeout(timer); off()
          if (c.ws.readyState === 1) c.ws.send(JSON.stringify({ t: 'cancel', id }))
          reject(new HandError('CANCELLED', `lệnh ${method} đã bị huỷ giữa chừng`))
        }
        signal.addEventListener('abort', onAbort, { once: true })
        off = () => signal.removeEventListener('abort', onAbort)
      }
      c.ws.send(JSON.stringify({ t: 'call', id, method, params, timeoutMs }))
    })
  }

  /** Mở luồng trên máy; dữ liệu đến trước khi gắn onData được giữ lại rồi trả khi gắn. */
  async openStream(machineId: string, params: { botId: string; kind: 'vnc' | 'pty' | 'agent'; agent?: string; resume?: string; cols?: number; rows?: number }): Promise<HandStream> {
    const { id, cwd } = await this.call<{ id: number; cwd?: string }>(machineId, 'stream.open', params, 30_000)
    const c = this.conns.get(machineId)
    if (!c) throw new HandError('MACHINE_LOST', 'máy tính mất kết nối giữa chừng')
    let early: Buffer[] = []
    let dataCb: ((b: Buffer) => void) | undefined
    let endCb: (() => void) | undefined
    let ended = false
    c.streams.set(id, {
      onData: (b) => { if (dataCb) dataCb(b); else early.push(Buffer.from(b)) },
      onEnd: () => { ended = true; endCb?.() },
    })
    const head = Buffer.alloc(4); head.writeUInt32BE(id)
    return {
      id, cwd,
      write: (b) => { if (c.ws.readyState === 1 && c.streams.has(id)) c.ws.send(Buffer.concat([head, b])) },
      resize: async (cols, rows) => { await this.call(machineId, 'stream.resize', { id, cols, rows }, 10_000) },
      close: () => {
        if (!c.streams.delete(id)) return
        if (c.ws.readyState === 1) c.ws.send(JSON.stringify({ t: 'stream.end', id }))
      },
      onData: (cb) => { dataCb = cb; for (const b of early) cb(b); early = [] },
      onEnd: (cb) => { endCb = cb; if (ended) cb() },
    }
  }

  /** Đóng kết nối đang mở của máy với mã cho trước (thu hồi 4403, tạm ngắt 4423, space tắt 4424). */
  kick(machineId: string, code: number, reason = REASON[code] ?? '') {
    const c = this.conns.get(machineId)
    if (!c) return
    c.ws.close(code, reason)
    this.drop(machineId, c)
  }

  disconnect(machineId: string) { const c = this.conns.get(machineId); if (c) { c.ws.terminate(); this.drop(machineId, c) } }

  async close() {
    clearInterval(this.beat)
    for (const [id, c] of this.conns) { c.ws.terminate(); this.drop(id, c) }
    await new Promise<void>((r) => this.wss.close(() => r()))
  }
}
