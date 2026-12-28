import { SseParser } from '@aris/contracts/public-api'
import { CliError, EXIT } from './exit.ts'

type Opts = { url: string; key: string; fetch?: typeof fetch; sleep?: (ms: number) => Promise<void> }
const codeOf = (status: number, code: string) => status === 401 || status === 403 ? EXIT.auth : code === 'team_partial' || code === 'model_unmatched' ? EXIT.team : status === 409 && code === 'busy' ? EXIT.failed : status >= 500 || status === 429 ? EXIT.network : EXIT.usage

export class ApiClient {
  private f: typeof fetch; private sleep: (ms: number) => Promise<void>
  constructor(private o: Opts) { this.f = o.fetch ?? fetch; this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))) }

  private async req(method: string, path: string, body?: unknown, accept = 'application/json', signal?: AbortSignal): Promise<Response> {
    for (let attempt = 0; ; attempt++) {
      let res: Response
      try {
        res = await this.f(`${this.o.url}${path}`, { method, signal, headers: { authorization: `Bearer ${this.o.key}`, accept, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined })
      } catch (e) {
        if (signal?.aborted) throw e
        throw new CliError(`Không gọi được ${this.o.url}: ${(e as Error).message}`, EXIT.network)
      }
      if (res.status === 429 && attempt < 3) { const ra = Number(res.headers.get('retry-after')); await this.sleep((Number.isFinite(ra) ? Math.min(60, Math.max(0, ra)) : 1) * 1000); continue }
      if (!res.ok) {
        const j = await res.json().catch(() => null) as { error?: { code?: string; message?: string } } | null
        throw new CliError(j?.error?.message ?? `Lỗi ${res.status}`, codeOf(res.status, j?.error?.code ?? ''))
      }
      return res
    }
  }
  async get<T>(path: string): Promise<T> { return (await this.req('GET', path)).json() as Promise<T> }
  async post<T>(path: string, body?: unknown): Promise<T> { return (await this.req('POST', path, body ?? {})).json() as Promise<T> }
  async patch<T>(path: string, body: unknown): Promise<T> { return (await this.req('PATCH', path, body)).json() as Promise<T> }
  async stream(path: string, body: unknown, onEvent: (e: { event: string; data: any }) => void, signal?: AbortSignal): Promise<void> {
    const res = await this.req('POST', path, body, 'text/event-stream', signal)
    const p = new SseParser(); const dec = new TextDecoder(); const r = res.body!.getReader()
    for (;;) { const { value, done } = await r.read(); if (done) return; for (const e of p.push(dec.decode(value, { stream: true }))) onEvent({ event: e.event, data: JSON.parse(e.data) }) }
  }
}
