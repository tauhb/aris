import { createReadStream } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { Readable } from 'node:stream'
import { Hono } from 'hono'

/** Tên tệp phát được: chữ, số, chấm, gạch; không bắt đầu bằng chấm (không .env), không thoát thư mục. */
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const TYPE: Record<string, string> = { '.yml': 'text/yaml; charset=utf-8', '.dmg': 'application/x-apple-diskimage', '.exe': 'application/vnd.microsoft.portable-executable', '.zip': 'application/zip', '.blockmap': 'application/octet-stream' }
const ext = (n: string) => n.slice(n.lastIndexOf('.'))

/**
 * Header Range một đoạn (`bytes=a-b`, `bytes=a-`, `bytes=-n`) → [đầu, cuối] (cuối tính cả).
 * null: không có/không hỗ trợ (nhiều đoạn, đơn vị khác) → trả cả tệp; 'bad': đoạn sai → 416.
 */
export function parseRange(header: string | undefined, size: number): [number, number] | null | 'bad' {
  if (!header) return null
  const m = header.trim().match(/^bytes=(.*)$/i)
  if (!m) return null
  const spec = m[1]!.trim()
  if (spec.includes(',')) return null
  const r = spec.match(/^(\d*)-(\d*)$/)
  if (!r || (!r[1] && !r[2])) return 'bad'
  if (!r[1]) {
    const n = Number(r[2])
    return n > 0 && size > 0 ? [Math.max(0, size - n), size - 1] : 'bad'
  }
  const start = Number(r[1])
  if (start >= size || (r[2] && Number(r[2]) < start)) return 'bad'
  return [start, r[2] ? Math.min(Number(r[2]), size - 1) : size - 1]
}

/** GĐ 7 D1: phát app desktop từ máy chủ aris (công khai: chỉ là chương trình, không chứa bí mật). */
export function desktopRoutes(o: { dir?: string } = {}): Hono {
  const dir = () => o.dir ?? process.env.ARIS_DESKTOP_RELEASES ?? resolve(import.meta.dirname, '../../../.data/desktop')
  const app = new Hono()
  app.get('/info', async (c) => {
    const names = await readdir(dir()).catch(() => [] as string[])
    const yml = (await readFile(resolve(dir(), 'latest-mac.yml'), 'utf8').catch(() => null)) ?? (await readFile(resolve(dir(), 'latest.yml'), 'utf8').catch(() => null))
    const version = yml?.match(/^version:\s*([0-9][\w.+-]*)\s*$/m)?.[1] ?? null
    const link = (n: string) => (version && names.includes(n) ? `/api/desktop/dl/${n}` : null)
    return c.json({ app: 'aris', version, mac: link(`aris-${version}-arm64.dmg`), macIntel: link(`aris-${version}-x64.dmg`), windows: link(`aris-${version}-x64.exe`) })
  })
  app.get('/dl/:name', async (c) => {
    const name = c.req.param('name')
    if (!NAME.test(name) || !TYPE[ext(name)]) return c.json({ error: 'NOT_FOUND' }, 404)
    const path = resolve(dir(), name)
    const st = await stat(path).catch(() => null)
    if (!st?.isFile()) return c.json({ error: 'NOT_FOUND' }, 404)
    // Phát theo luồng (tệp cài 100–200 MB, endpoint công khai): không đọc cả tệp vào RAM.
    const base = { 'content-type': TYPE[ext(name)]!, 'content-disposition': `attachment; filename="${name}"`, 'cache-control': 'no-cache', 'accept-ranges': 'bytes' }
    const range = parseRange(c.req.header('range'), st.size)
    if (range === 'bad') return c.body(null, 416, { ...base, 'content-range': `bytes */${st.size}` })
    const [start, end] = range ?? [0, st.size - 1]
    const len = st.size === 0 ? 0 : end - start + 1
    const headers = { ...base, 'content-length': String(len), ...(range ? { 'content-range': `bytes ${start}-${end}/${st.size}` } : {}) }
    // HEAD: Hono chạy handler GET rồi bỏ body mà không đóng luồng — không mở tệp, chỉ trả header (tránh rò fd trên endpoint công khai).
    if (c.req.method === 'HEAD') return c.body(null, range ? 206 : 200, headers)
    const body = len === 0 ? new Uint8Array() : (Readable.toWeb(createReadStream(path, { start, end })) as ReadableStream<Uint8Array>)
    return c.body(body, range ? 206 : 200, headers)
  })
  return app
}
