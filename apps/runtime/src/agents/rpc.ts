import { StringDecoder } from 'node:string_decoder'
import type { HandStream } from '../computers/hub.ts'

/** Lỗi JSON-RPC: từ CLI về, hoặc handler ném ra để trả về CLI. */
export class RpcError extends Error {
  constructor(public code: number, message: string) { super(message); this.name = 'RpcError' }
}

/** Mã của `codex app-server` khi yêu cầu lạ; cũng là mã runtime trả cho yêu cầu không xử lý. */
export const METHOD_NOT_FOUND = -32601
/** Luồng hand đã đứt. Không trùng mã nào của CLI. */
export const STREAM_ENDED = -32099

interface Pending { resolve(v: unknown): void; reject(e: Error): void; timer: NodeJS.Timeout }
export interface RpcHandlers {
  onNotification?(method: string, params: any): void
  /** Yêu cầu từ CLI (có id). Ném RpcError để trả lỗi. Không có thì trả -32601 ngay. */
  onRequest?(method: string, params: any, id: string | number): Promise<unknown>
  onEnd?(): void
}

/** Đọc luồng theo dòng JSON. Dòng không phải JSON thì bỏ qua. */
export function readJsonLines(stream: Pick<HandStream, 'onData' | 'onEnd'>, onMessage: (m: any) => void, onEnd: () => void) {
  const decoder = new StringDecoder('utf8')
  let buf = ''
  stream.onData((b) => {
    buf += decoder.write(b)
    const lines = buf.split('\n')
    buf = lines.pop() ?? ''
    for (const line of lines) {
      if (!line.trim()) continue
      let m: unknown
      try { m = JSON.parse(line) } catch { continue }
      if (m !== null && typeof m === 'object') onMessage(m)
    }
  })
  stream.onEnd(onEnd)
}

/** JSON-RPC theo dòng trên luồng của aris-hand. `jsonrpc`: CLI đòi trường `jsonrpc` trong mỗi tin (ACP), Codex thì không. */
export class LineRpc {
  private seq = 0
  private pending = new Map<number, Pending>()
  ended = false

  constructor(private stream: Pick<HandStream, 'write' | 'close' | 'onData' | 'onEnd'>, private h: RpcHandlers = {}, private o: { jsonrpc?: boolean } = {}) {
    readJsonLines(stream, (m) => this.message(m), () => this.finish())
  }

  call<T = any>(method: string, params: unknown, timeoutMs = 60_000): Promise<T> {
    if (this.ended) return Promise.reject(new RpcError(STREAM_ENDED, 'luồng CLI đã đóng'))
    const id = ++this.seq
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new RpcError(STREAM_ENDED, `lệnh ${method} quá ${timeoutMs} ms`)) }, timeoutMs)
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer })
      this.send({ id, method, params })
    })
  }

  notify(method: string, params?: unknown) { this.send(params === undefined ? { method } : { method, params }) }

  close() { this.stream.close() }

  private send(o: object) { this.stream.write(Buffer.from(`${JSON.stringify(this.o.jsonrpc ? { jsonrpc: '2.0', ...o } : o)}\n`)) }

  private message(m: any) {
    if (typeof m.method === 'string' && m.id !== undefined) return void this.request(m.method, m.params, m.id)
    if (typeof m.method === 'string') return void this.h.onNotification?.(m.method, m.params)
    const p = this.pending.get(m.id)
    if (!p) return
    this.pending.delete(m.id); clearTimeout(p.timer)
    if (m.error) p.reject(new RpcError(Number(m.error.code ?? 0), String(m.error.message ?? 'lỗi không rõ')))
    else p.resolve(m.result)
  }

  private async request(method: string, params: unknown, id: string | number) {
    try {
      if (!this.h.onRequest) throw new RpcError(METHOD_NOT_FOUND, `không hỗ trợ ${method}`)
      this.send({ id, result: await this.h.onRequest(method, params, id) })
    } catch (e) {
      const err = e instanceof RpcError ? e : new RpcError(-32603, (e as Error).message)
      if (!this.ended) this.send({ id, error: { code: err.code, message: err.message } })
    }
  }

  private finish() {
    if (this.ended) return
    this.ended = true
    for (const [, p] of this.pending) { clearTimeout(p.timer); p.reject(new RpcError(STREAM_ENDED, 'luồng CLI đã đóng')) }
    this.pending.clear()
    this.h.onEnd?.()
  }
}
