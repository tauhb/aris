import { createHash } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { listRules, open, schema, seal, unwrapSpaceKey, type Db, type Trigger } from '@aris/db'
import { summarize } from '../approvals/classify.ts'
import { BLOCKED, ruleMatches } from '../approvals/policy.ts'
import { HandError } from '../computers/hub.ts'
import { safeFetch, type SafeFetchOptions } from '../secrets/egress.ts'

type Watch = Extract<Trigger, { kind: 'watch' }>

/** Diff đưa vào lượt chạy tối đa 8 KiB. */
export const WATCH_DIFF_MAX = 8 * 1024
/** Bản chụp nội dung giữ lại (mã hoá) để lần sau so diff. */
const SNAPSHOT_MAX = 256 * 1024
const COMMAND_TIMEOUT_MS = 60_000
const URL_NET = { timeoutMs: 30_000, maxBytes: 1 << 20 }

export interface WatchDeps {
  db: Db; master: Buffer
  /** Gọi máy của bot (ComputerManager.call): máy ngủ thì được đánh thức. */
  call<T>(botId: string, method: string, params: unknown, timeoutMs: number): Promise<T>
  /** Chỉ test đặt: DNS giả, CA tự ký cho safeFetch. */
  net?: Partial<SafeFetchOptions>
}

export interface WatchRoutine { id: string; spaceId: string; botId: string; trigger: Trigger; watchState: string | null }
export interface WatchResult { changed: boolean; hash: string; diff?: string; /** watchState mới cần lưu */ state: string }

/** Watch bị chặn theo Block list: không chạy, ghi lý do. */
export class WatchBlocked extends Error {}

const sha = (s: string) => createHash('sha256').update(s).digest('hex')
const watchAad = (id: string, spaceId: string) => `routine_watch:${id}:${spaceId}`

function cutBytes(s: string, max: number, note: string): string {
  if (Buffer.byteLength(s) <= max) return s
  let out = s.slice(0, max)
  while (Buffer.byteLength(out) + Buffer.byteLength(note) > max) out = out.slice(0, -64)
  return out + note
}

/** Diff theo dòng: dòng mất (-) rồi dòng mới (+), rút gọn tối đa 8 KiB. */
export function lineDiff(before: string, after: string): string {
  const a = before.split('\n'), b = after.split('\n')
  const sa = new Set(a), sb = new Set(b)
  const out = [...a.filter((l) => !sb.has(l)).map((l) => `- ${l}`), ...b.filter((l) => !sa.has(l)).map((l) => `+ ${l}`)]
  return cutBytes(out.join('\n') || '(nội dung đổi thứ tự hoặc lặp dòng)', WATCH_DIFF_MAX, '\n… (cắt bớt)')
}

/** Chữ của trang HTML: bỏ script/style và thẻ, mỗi khối một dòng. */
export function pageText(html: string): string {
  return html
    .replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, '')
    .replace(/<\/?(p|div|br|li|tr|h[1-6]|section|article|header|footer|ul|ol|table)\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n')
}

/** Tách lệnh theo toán tử nối, chuyển hướng, thay thế lệnh. */
const SPLIT = /\$\(|[;&|`<>()\n\r]+/

async function blocked(d: WatchDeps, r: WatchRoutine, tool: string, args: unknown) {
  const rules = (await d.db.transaction((tx) => listRules(tx, { spaceId: r.spaceId, botId: r.botId }))).filter((x) => x.effect === 'block')
  const summary = summarize(tool, args)
  // Watch chạy không hỏi lại nên chặt hơn cửa duyệt: lệnh nối thì xét cả từng đoạn.
  const parts = tool === 'shell' ? [summary, ...summary.split(SPLIT).map((x) => x.trim()).filter(Boolean)] : [summary]
  if (rules.some((x) => parts.some((p) => ruleMatches(x, tool, p)))) throw new WatchBlocked(BLOCKED)
}

async function read(d: WatchDeps, r: WatchRoutine, w: Watch): Promise<string> {
  if (w.source === 'command') {
    await blocked(d, r, 'shell', { command: w.target })
    const x = await d.call<{ exitCode: number; stdout: string }>(r.botId, 'shell.exec', { command: w.target, timeoutMs: COMMAND_TIMEOUT_MS }, COMMAND_TIMEOUT_MS + 5_000)
    return x.stdout
  }
  if (w.source === 'file') {
    await blocked(d, r, 'read_file', { path: w.target })
    try {
      return (await d.call<{ content: string }>(r.botId, 'fs.read', { path: w.target, encoding: 'utf8' }, 60_000)).content
    } catch (e) {
      if (!(e instanceof HandError) || e.code !== 'BAD_PARAMS') throw e
      if (/nhị phân/.test(e.message)) {
        const b = (await d.call<{ content: string }>(r.botId, 'fs.read', { path: w.target, encoding: 'base64' }, 60_000)).content
        return `[tệp nhị phân, sha256 ${sha(b)}]`
      }
      // Thư mục: danh sách tệp sâu 2 cấp kèm kích thước.
      const l = await d.call<{ entries: Array<{ path: string; type: string; size: number }> }>(r.botId, 'fs.list', { path: w.target, depth: 2 }, 60_000)
      return l.entries.map((x) => (x.type === 'dir' ? `${x.path}/` : `${x.path}  ${x.size} B`)).sort().join('\n')
    }
  }
  await blocked(d, r, 'web_fetch', { url: w.target })
  const res = await safeFetch(w.target, { method: 'GET' }, { ...URL_NET, ...d.net })
  if (res.status < 200 || res.status >= 300) throw new Error(`trang trả mã ${res.status}`)
  const text = /<\w+[^>]*>/.test(res.body) ? pageText(res.body) : res.body
  if (!w.selector) return text
  const needle = w.selector.toLowerCase()
  return text.split('\n').filter((l) => l.toLowerCase().includes(needle)).join('\n')
}

async function spaceKey(d: WatchDeps, spaceId: string): Promise<Buffer> {
  const [k] = await d.db.select().from(schema.spaceKey).where(eq(schema.spaceKey.spaceId, spaceId))
  if (!k) throw new Error(`space ${spaceId} chưa có data key`)
  return unwrapSpaceKey(d.master, k.wrappedKey, spaceId)
}

/** Kiểm một watch, không gọi model. Lần đầu (chưa có state) chỉ trả hash, changed=false. */
export async function checkWatch(d: WatchDeps, r: WatchRoutine): Promise<WatchResult> {
  if (r.trigger.kind !== 'watch') throw new Error('routine không phải watch')
  const content = await read(d, r, r.trigger)
  const hash = sha(content)
  const key = await spaceKey(d, r.spaceId)
  // watchState: hash và bản chụp đã mã hoá theo space.
  const state = JSON.stringify({ h: hash, s: seal(key, cutBytes(content, SNAPSHOT_MAX, ''), watchAad(r.id, r.spaceId)) })
  let prev: { h: string; s: string } | null = null
  try { prev = r.watchState ? JSON.parse(r.watchState) : null } catch { prev = null }
  if (!prev?.h || prev.h === hash) return { changed: false, hash, state }
  const before = prev.s ? open(key, prev.s, watchAad(r.id, r.spaceId)) : ''
  return { changed: true, hash, diff: lineDiff(before, content), state }
}
