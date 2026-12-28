// Máy chủ /v1/embeddings giả kiểu OpenAI: vector túi từ (bỏ dấu, băm) để câu chung từ thì gần nhau. Không mạng ngoài.
import { createServer } from 'node:http'

const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').toLowerCase()
function hash(w: string): number { let h = 2166136261; for (const c of w) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return h >>> 0 }
export function fakeVector(text: string, dims = 1024): number[] {
  const v = new Array<number>(dims).fill(0)
  for (const w of fold(text).split(/[^a-z0-9]+/).filter((x) => x.length > 1)) v[hash(w) % dims]! += 1
  const n = Math.hypot(...v) || 1
  return v.map((x) => x / n)
}

export async function startFakeEmbeddings(o: { dims?: number } = {}) {
  const calls: Array<{ model: string; inputs: string[]; dimensions?: number }> = []
  let failStatus: number | null = null, failTimes = Infinity, dropTimes = 0
  const srv = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', () => {
      if (req.method !== 'POST' || !req.url?.endsWith('/embeddings')) { res.writeHead(404).end('{}'); return }
      const j = JSON.parse(body || '{}') as { model: string; input: string | string[]; dimensions?: number }
      const inputs = Array.isArray(j.input) ? j.input : [j.input]
      calls.push({ model: j.model, inputs, ...(j.dimensions ? { dimensions: j.dimensions } : {}) })
      if (dropTimes > 0) { dropTimes--; req.socket.destroy(); return }
      if (failStatus && failTimes > 0) { failTimes--; res.writeHead(failStatus, { 'content-type': 'application/json' }).end('{"error":{"message":"giả lỗi"}}'); return }
      const dims = o.dims ?? j.dimensions ?? 1024
      const data = inputs.map((t, index) => ({ object: 'embedding', index, embedding: fakeVector(t, dims) }))
      const tokens = inputs.reduce((n, t) => n + t.split(/\s+/).filter(Boolean).length, 0)
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ object: 'list', data, model: j.model, usage: { prompt_tokens: tokens, total_tokens: tokens } }))
    })
  })
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()))
  const port = (srv.address() as { port: number }).port
  return {
    url: `http://127.0.0.1:${port}/v1`, calls,
    fail(status: number | null, times = Infinity) { failStatus = status; failTimes = times },
    /** Cắt kết nối (không trả gì) `times` lần rồi trả bình thường. */
    dropConnections(times = 1) { dropTimes = times },
    close: () => new Promise<void>((r) => srv.close(() => r())),
  }
}
