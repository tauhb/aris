import { readFile } from 'node:fs/promises'
import type { Readable, Writable } from 'node:stream'
import { parseArgs } from 'node:util'
import type { PublicRunT } from '@aris/contracts/public-api'
import { saveConfig } from './config.ts'
import { CliError, EXIT } from './exit.ts'
import type { ApiClient } from './http.ts'

export type Io = { stdout: Writable; stderr: Writable; stdin: Readable; home: string }
/** Id đi vào đường dẫn /v1: chỉ chữ, số, gạch; sai thì lỗi cú pháp (mã 2). */
export function safeId(v: string, what = 'id'): string {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(v)) throw new CliError(`${what} không hợp lệ: chỉ gồm chữ, số, gạch ngang, gạch dưới.`, EXIT.usage)
  return encodeURIComponent(v)
}
const line = (w: Writable, s: string) => { w.write(`${s}\n`) }

export async function resolveBot(api: ApiClient, ref: string): Promise<string> {
  // Không liệt kê được bot (lỗi cú pháp/không thấy) thì coi ref là id; lỗi khoá và mạng vẫn báo thẳng.
  let bots: Array<{ id: string; name: string }>
  try { bots = (await api.get<{ bots: Array<{ id: string; name: string }> }>('/v1/bots')).bots } catch (e) {
    if (e instanceof CliError && e.code === EXIT.usage) return ref
    throw e
  }
  const hit = bots.find((b) => b.id === ref) ?? bots.filter((b) => b.name === ref)
  if (!Array.isArray(hit)) return hit.id
  if (hit.length === 1) return hit[0]!.id
  if (hit.length > 1) throw new CliError(`Có ${hit.length} bot tên "${ref}", dùng id bot.`, EXIT.usage)
  // Không thấy theo tên: thử như id (bot có thể không hiện trong danh sách).
  return ref
}

const exitOf = (s: PublicRunT['status']) => s === 'completed' ? EXIT.ok : s === 'failed' ? EXIT.failed : s === 'cancelled' ? EXIT.cancelled : s === 'needs_input' ? EXIT.needsInput : EXIT.timeout

export async function waitRun(api: ApiClient, runId: string, o: { waitSec: number; team: boolean; stderr: Writable; sleep?: (ms: number) => Promise<void> }): Promise<PublicRunT> {
  const until = Date.now() + o.waitSec * 1000
  const sleep = o.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)))
  let told = false
  for (;;) {
    const left = Math.max(0, Math.ceil((until - Date.now()) / 1000))
    const s = await api.get<PublicRunT>(`/v1/runs/${encodeURIComponent(runId)}?wait=${Math.min(60, left)}${o.team ? '&waitFor=team' : ''}`)
    if (s.status === 'completed' || s.status === 'failed' || s.status === 'cancelled') return s
    if (s.status === 'needs_input' && s.waiting && !told) { line(o.stderr, `Bot đang chờ anh xử lý trên web: ${s.waiting.actionUrl}`); told = true }
    if (Date.now() >= until) return s
    if (s.status === 'needs_input') await sleep(Math.min(5_000, until - Date.now()))
  }
}

export async function cmdRun(api: ApiClient, args: string[], io: Io, json: boolean): Promise<number> {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { conversation: { type: 'string' }, wait: { type: 'string', default: '600' }, team: { type: 'boolean', default: false }, stream: { type: 'boolean', default: false } } })
  const [ref, input] = positionals
  if (!ref || !input) throw new CliError('Cách dùng: aris run <bot> "<việc>" [--conversation ID] [--wait GIÂY] [--team] [--stream]', EXIT.usage)
  const waitSec = Number(values.wait)
  if (!Number.isFinite(waitSec) || waitSec < 0) throw new CliError('--wait phải là số giây ≥ 0.', EXIT.usage)
  const botId = safeId(await resolveBot(api, ref), 'Bot')
  const body = { input, ...(values.conversation ? { conversationId: values.conversation } : {}) }
  if (values.stream && waitSec > 0) {
    let final: { event: string; data: any } | null = null
    let needsInput = false
    const ac = new AbortController(); const timer = waitSec > 0 ? setTimeout(() => ac.abort(), waitSec * 1000) : undefined
    try {
      await api.stream(`/v1/bots/${botId}/runs`, body, (e) => {
        if (json) line(io.stdout, JSON.stringify(e))
        else if (e.event === 'message.delta') io.stdout.write(e.data.text)
        else if (e.event === 'run.needs_input') line(io.stderr, `Bot đang chờ anh xử lý trên web: ${e.data.actionUrl}`)
        if (e.event === 'run.needs_input') needsInput = true
        if (e.event === 'run.completed' || e.event === 'run.failed' || e.event === 'run.cancelled') final = e
      }, ac.signal)
    } catch (e) { if (!ac.signal.aborted) throw e } finally { clearTimeout(timer) }
    if (!json) io.stdout.write('\n')
    const f = final as { event: string; data: any } | null
    if (!f) return needsInput ? EXIT.needsInput : EXIT.timeout
    if (f.event === 'run.failed' && !json) line(io.stderr, f.data.error)
    return f.event === 'run.completed' ? EXIT.ok : f.event === 'run.failed' ? EXIT.failed : EXIT.cancelled
  }
  const started = await api.post<{ runId: string; conversationId: string; status: string }>(`/v1/bots/${botId}/runs`, body)
  if (waitSec === 0) { line(io.stdout, json ? JSON.stringify(started) : `Đã gửi. runId ${started.runId}, conversationId ${started.conversationId}`); return EXIT.ok }
  const s = await waitRun(api, started.runId, { waitSec, team: values.team!, stderr: io.stderr })
  if (json) line(io.stdout, JSON.stringify(s))
  else if (s.status === 'completed') line(io.stdout, s.output ?? '')
  else if (s.status === 'failed') line(io.stderr, s.error ?? 'Lượt chạy hỏng')
  else if (s.status !== 'needs_input') line(io.stderr, `Hết giờ chờ, lượt còn ${s.status}. Xem lại: aris runs get ${s.runId}`)
  return exitOf(s.status)
}

export async function cmdTeamApply(api: ApiClient, args: string[], io: Io, json: boolean): Promise<number> {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { 'dry-run': { type: 'boolean', default: false } } })
  const path = positionals[0]
  if (!path) throw new CliError('Cách dùng: aris team apply <tệp.md> [--dry-run]', EXIT.usage)
  let file: string
  try { file = await readFile(path, 'utf8') } catch { throw new CliError(`Không đọc được tệp ${path}.`, EXIT.usage) }
  const r = await api.post<any>('/v1/teams/apply', { file, dryRun: values['dry-run'] })
  if (json) line(io.stdout, JSON.stringify(r))
  else if (r.result === 'created') line(io.stdout, `Đã tạo ${r.bots.length} bot: ${r.bots.map((b: any) => b.name).join(', ')}. Bot ở chế độ Hỏi, lịch tạm dừng.`)
  else if (r.result === 'skipped') line(io.stdout, `Đội đã có đủ trong space, không làm gì: ${r.bots.join(', ')}.`)
  else line(io.stdout, `Xem trước: ${r.preview.bots.length} bot, ${r.preview.groups.length} nhóm. Chưa tạo gì.`)
  return EXIT.ok
}

export async function cmdLogin(args: string[], io: Io, make: (url: string, key: string) => ApiClient): Promise<number> {
  const { values } = parseArgs({ args, options: { url: { type: 'string' } } })
  if (!values.url) throw new CliError('Cách dùng: aris login --url <địa chỉ aris>, rồi dán khoá API.', EXIT.usage)
  io.stderr.write('Dán khoá API rồi Enter: ')
  let buf = ''
  // TTY raw: Enter là \r, Ctrl-C là \x03 (không còn tự ngắt).
  read: for await (const c of io.stdin) {
    for (const ch of String(c)) {
      if (ch === '\x03') { io.stderr.write('\n'); throw new CliError('Đã huỷ đăng nhập.', EXIT.usage) }
      if (ch === '\r' || ch === '\n') break read
      buf += ch
    }
  }
  const key = buf.trim(); const url = values.url.replace(/\/+$/, '')
  const me = await make(url, key).get<{ user: { name: string }; space: { name: string }; key: { level: string } }>('/v1/me')
  await saveConfig(io.home, { url, key })
  line(io.stdout, `Đã lưu. ${me.user.name} · space ${me.space.name} · mức ${me.key.level}.`)
  return EXIT.ok
}
