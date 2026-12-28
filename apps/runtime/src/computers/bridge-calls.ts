import { randomUUID } from 'node:crypto'
import { AppError, CHAT_FILE_BYTES, FileInputError, publishVersion, resolveBindings, saveFile, schema, TableError, type Db } from '@aris/db'
import { APP_LIMITS, assetMime, assetNameOk } from '@aris/contracts/apps'
import { eq } from 'drizzle-orm'
import { AppBindingZ, TABLE_LIMITS, type AppBinding } from '@aris/contracts/tables'
import type { Projector } from '../projector.ts'
import { privateSession, type SessionKey } from '../session-key.ts'
import { HandError } from './hub.ts'
import type { ComputerManager } from './manager.ts'
import { enterScreen, frameSaver, handleScreenCall, isScreenTool, type ScreenTool } from './screen-calls.ts'
import { botHasVision, describeImage } from './vision.ts'
import type { Leases } from './lease.ts'
import type { Screens } from './screen-owner.ts'
import { needText, type Needs } from './need.ts'
import { fillSecret } from './secrets.ts'
import type { EphemeralSecrets } from '../secrets/request.ts'
import { recordComputerEvent } from '@aris/db'

export type ToolName = 'request_takeover' | 'fill_secret' | 'shell' | 'list_files' | 'read_file' | 'write_file' | 'edit_file' | 'search_files' | 'attach_file' | 'publish_app' | ScreenTool
/** external: cửa duyệt đã nhường lời gọi này cho bộ duyệt máy ngoài. */
export interface BridgeCall { type: 'computer.call'; callId: string; /** Bot thật: runtime đã dịch từ khoá phiên của bridge ở một điểm duy nhất (index.ts). */ botId: string; /** Phiên gọi (id bot hoặc `botId~threadId`). Thiếu thì coi là phiên riêng của bot. */ session?: SessionKey; runId?: string; /** Chỉ có khi lời gọi đến từ agent con (subagent, fork): để sổ đã-đọc tách con khỏi cha. */ subagentId?: string; tool: ToolName; args: Record<string, unknown>; external?: boolean }
export interface BridgeResult { type: 'computer.result'; callId: string; ok: boolean; text: string; image?: { data: string; mediaType: 'image/jpeg' } }

import { throwIfCancelled } from './cancel.ts'
import { openMachineFile } from './file-transfer.ts'
import { guardOf, hashOf } from './file-guard.ts'

const str = (v: unknown, name: string) => { if (typeof v !== 'string' || !v) throw new HandError('BAD_PARAMS', `thiếu ${name}`); return v }
const MIME: Record<string, string> = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', json: 'application/json', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', zip: 'application/zip' }

const READ_ALL = 'đọc hết tệp (tệp dài thì đọc tiếp theo offset cho tới dòng cuối)'
/** Tệp đã có mà người gọi chưa đọc hết: chưa ghi gì. */
const CONFLICT_UNREAD = (p: string) => `${p} đã có sẵn và bạn chưa đọc hết nó, nên chưa ghi gì. Gọi read_file ${p} để ${READ_ALL}, rồi ghi lại (gộp nội dung cần giữ); hoặc dùng edit_file để sửa một đoạn.`
const CONFLICT_CHANGED = (p: string) => `${p} đã bị đổi từ lần bạn đọc hoặc ghi cuối (có thể do bot khác), nên chưa ghi gì. Gọi read_file ${p} để lấy bản mới (${READ_ALL}), gộp phần của bạn vào rồi ghi lại; hoặc dùng edit_file để sửa một đoạn.`
/** read_file đọc được tới đây (khớp maxReadUTF8 của aris-hand); lớn hơn hay không phải UTF-8 thì không có đường nào để "đọc rồi ghi". */
const READABLE_MAX = 1 << 20
const readable = (b: Buffer) => { if (b.length > READABLE_MAX) return false; try { new TextDecoder('utf-8', { fatal: true }).decode(b); return true } catch { return false } }

function numbered(content: string, offset: number, limit: number) {
  const lines = content.split('\n')
  const slice = lines.slice(offset, offset + limit)
  const body = slice.map((l, i) => `${String(offset + i + 1).padStart(5)}  ${l}`).join('\n')
  const more = offset + limit < lines.length ? `\n… còn ${lines.length - offset - limit} dòng, đọc tiếp với offset=${offset + limit}` : ''
  return body + more
}

/**
 * Đọc tệp văn bản trong máy của bot thay cho bot: lệnh của read_file, qua bộ duyệt máy ngoài như read_file (không phải lời hỏi nội bộ).
 * render_plot đọc tệp số liệu bằng hàm này để không có đường đọc tệp nào khác read_file.
 */
export async function readBotFile(manager: ComputerManager, m: Pick<BridgeCall, 'botId' | 'runId' | 'session' | 'external'>, path: string, signal?: AbortSignal): Promise<string> {
  return (await manager.call<{ content: string }>(m.botId, 'fs.read', { path, encoding: 'utf8' }, 60_000, { runId: m.runId, session: m.session, external: m.external, signal })).content
}

/** Đọc tệp nhị phân trên máy của bot để gắn vào ô bảng: cùng đường fs.read và bảng MIME với attach_file; đọc tối đa `maxBytes + 1` để biết tệp quá lớn mà không kéo cả tệp. */
export async function readBotFileBytes(manager: ComputerManager, m: Pick<BridgeCall, 'botId' | 'runId' | 'session' | 'external'>, path: string, maxBytes: number): Promise<{ name: string; mime: string; data: Buffer }> {
  const r = await manager.call<{ content: string }>(m.botId, 'fs.read', { path, encoding: 'base64', length: maxBytes + 1 }, 60_000, { runId: m.runId, session: m.session, external: m.external })
  const name = path.split('/').at(-1) || path
  return { name, mime: MIME[name.split('.').at(-1)?.toLowerCase() ?? ''] ?? 'application/octet-stream', data: Buffer.from(r.content, 'base64') }
}

/** Đổi lời gọi tool của bot thành lệnh aris-hand; trả về chữ để đưa thẳng cho model. */
export async function handleBridgeCall(d: { manager: ComputerManager; projector: Projector; db: Db; master: Buffer; /** Gốc web (ARIS_BASE_URL) để ghép previewUrl của trang App; thiếu thì trả đường dẫn tương đối. */ baseUrl?: string; /** Phạm vi runner (`space:<id>`), bắt buộc: publish_app chỉ cho bot cùng space; thiếu thì từ chối. */ scope: string; leases?: Leases; needs?: Needs; ephemeral?: EphemeralSecrets
  /** Màn hình của bot: một phiên giữ mỗi lúc (xem ScreenOwners). */
  screens?: Screens
  isWorkRun?: (runId: string) => Promise<boolean>
  /** Env cho shell từ bí mật kiểu env. */
  secretEnv?: (botId: string, runId: string | undefined, names: string[]) => Promise<Record<string, string>> }, m: BridgeCall,
  /** Abort khi người dùng bấm Dừng hoặc lượt quá giờ: lệnh trên máy bị huỷ thật và lời gọi trả [CANCELLED]. */
  signal?: AbortSignal): Promise<BridgeResult> {
  const a = m.args ?? {}
  const call = <T>(method: string, params: unknown, timeoutMs = 60_000) => d.manager.call<T>(m.botId, method, params, timeoutMs, { runId: m.runId, session: m.session, external: m.external, signal })
  // Ghi tệp trên cùng máy: tuần tự theo (máy, đường dẫn thật) và phải đọc trước khi đè (xem file-guard.ts).
  // Giới hạn: `shell` ghi tệp đi vòng qua khoá và sổ này; chỉ lần write_file kế tiếp mới thấy tệp đã đổi.
  const guard = guardOf(d.manager)
  /** Mọi tool đụng Chromium của bot (tool màn hình, fill_secret, request_takeover) phải vào màn hình trước: phiên khác đang giữ thì chờ rồi [BUSY], chưa chụp hay gõ gì. */
  let screenDone: (() => void) | undefined
  const holdScreen = async () => { screenDone = await enterScreen(d, m.botId, m.session ?? privateSession(m.botId), m.runId, signal, m.tool) }
  /** Hỏi máy không qua bộ duyệt (xem ComputerManager.call opts.internal). */
  const ask = <T>(method: string, params: unknown) => d.manager.call<T>(m.botId, method, params, 60_000, { runId: m.runId, session: m.session, external: m.external, internal: true, signal })
  /** Khoá và khoá sổ-đã-đọc: đường dẫn qua fs.resolve của máy nên `a.txt` và `./a.txt` (hay đường qua symlink) là một. Khoá ghi (lock) theo máy nên chung mọi phiên; sổ đã-đọc (seen) theo phiên: phiên nhóm và phiên riêng của cùng bot, agent con và cha đều tách nhau. */
  const keys = async (path: string) => {
    const computer = await d.manager.forBot(m.botId)
    const r = await ask<{ path?: string }>('fs.resolve', { path })
    // Không khoá theo đoán: hai khoá cho một tệp là khoá hỏng. fs.resolve chạy được cả trên máy ngoài (internal, không thẻ duyệt).
    if (typeof r?.path !== 'string' || !r.path) throw new HandError('INTERNAL', 'không xác định được đường dẫn thật của tệp, chưa ghi gì. Thử lại.')
    const real = r.path
    return { lock: `${computer}\0${real}`, seen: `${computer}\0${m.session ?? m.botId}\0${m.subagentId ?? ''}\0${real}` }
  }
  const withLock = async <T>(key: string, job: () => Promise<T>): Promise<T> => {
    const release = await guard.locks.acquire(key, signal, guard.waitMs)
    try { return await job() } finally { release() }
  }
  /** Nội dung hiện tại của tệp: null nếu chưa có, 'unreadable' nếu read_file không đọc nổi (trên 1 MB, không phải UTF-8, trên 10 MB). */
  const peek = async (path: string): Promise<Buffer | null | 'unreadable'> => {
    try {
      const b = Buffer.from((await ask<{ content: string }>('fs.read', { path, encoding: 'base64' })).content, 'base64')
      return readable(b) ? b : 'unreadable'
    } catch (e) {
      if (e instanceof HandError && e.code === 'NOT_FOUND') return null
      if (e instanceof HandError && e.code === 'TOO_LARGE') return 'unreadable'
      throw e
    }
  }
  /**
   * Ghi nhận người gọi đã đọc bản này qua read_file (offset/limit tính theo dòng). Chỉ khi các lần đọc liền nhau phủ hết các dòng của cùng một bản mới tính là đã đọc.
   * Không tìm được đường dẫn thật thì bỏ qua: lần ghi sau chỉ [CONFLICT] thêm một lần.
   */
  const remember = async (path: string, content: string, offset: number, limit: number) => {
    try {
      const k = (await keys(path)).seen, hash = hashOf(Buffer.from(content, 'utf8')), lines = content.split('\n').length
      const start = Number.isFinite(offset) ? Math.max(0, offset) : 0, end = Math.min(lines, start + (Number.isFinite(limit) ? Math.max(0, limit) : 0))
      const [h, n] = (guard.partial.get(k) ?? '|0').split('|')
      // Trang kế tiếp (hoặc chồng lên) trang trước của cùng bản thì nối thêm; nếu không thì chỉ tính từ trang này.
      const covered = h === hash && start <= Number(n) ? Math.max(Number(n), end) : (start === 0 ? end : 0)
      if (covered >= lines) guard.seen.set(k, hash); else guard.partial.set(k, `${hash}|${covered}`)
    } catch { /* chỉ là sổ phụ */ }
  }
  try {
    if (m.tool === 'request_takeover') {
      if (!d.needs) throw new HandError('BAD_PARAMS', 'chưa bật nhờ người')
      const reason = str(a.reason, 'reason')
      // Chụp màn hình là nhìn trang của phiên đang giữ rồi đăng ảnh và mời người vào cầm máy ở trang đó: phải vào màn hình trước.
      await holdScreen()
      let frameFileId: string | null = null
      try {
        const c = await d.manager.call<{ jpeg: string }>(m.botId, 'screen.capture', { botId: m.botId, force: true }, 15_000, { signal, session: m.session })
        frameFileId = await frameSaver(d.db, d.master)(m.botId, Buffer.from(c.jpeg, 'base64'))
      } catch (e) {
        // Huỷ thì thôi hẳn, đừng đăng thẻ chờ người tới 30 phút cho một lượt đã dừng. Lỗi khác (máy chưa có màn hình): thẻ không có ảnh.
        if (e instanceof HandError && e.code === 'CANCELLED') throw e
      }
      throwIfCancelled(signal, 'request_takeover')
      const computerId = await d.manager.forBot(m.botId)
      await d.db.transaction((tx) => recordComputerEvent(tx, d.master, { computerId, botId: m.botId, runId: m.runId ?? null, kind: 'need', data: { tool: 'request_takeover', reason }, frameFileId }))
      throwIfCancelled(signal, 'request_takeover')
      const outcome = await d.needs.request(m.botId, m.runId, reason, frameFileId, m.session)
      return { type: 'computer.result', callId: m.callId, ok: true, text: needText(outcome) }
    }
    if (m.tool === 'fill_secret') {
      const name = str(a.name, 'name'), ref = typeof a.ref === 'string' && a.ref ? a.ref : undefined
      // Gõ bí mật vào trang của phiên đang giữ màn hình là lẫn phiên: phải vào màn hình trước, trước cả lúc chờ người cầm máy.
      await holdScreen()
      if (d.leases) await d.leases.waitFree(m.botId)
      // Bị huỷ trong lúc người đang cầm máy: người trả máy rồi cũng không được điền bí mật nữa.
      throwIfCancelled(signal, 'fill_secret')
      const text = await fillSecret(d, m.botId, name, ref, m.runId, signal, m.session)
      const computerId = await d.manager.forBot(m.botId)
      await d.db.transaction((tx) => recordComputerEvent(tx, d.master, { computerId, botId: m.botId, runId: m.runId ?? null, kind: 'secret', data: { tool: 'fill_secret', name, ref } }))
      return { type: 'computer.result', callId: m.callId, ok: true, text }
    }
    if (isScreenTool(m.tool)) {
      const r = await handleScreenCall({
        manager: d.manager, db: d.db, master: d.master, saveFrame: frameSaver(d.db, d.master), leases: d.leases, screens: d.screens, isWorkRun: d.isWorkRun,
        hasVision: (botId) => botHasVision(d.db, botId), describe: (botId, jpeg) => describeImage(d, botId, jpeg),
      }, { botId: m.botId, session: m.session, runId: m.runId, tool: m.tool, args: a, external: m.external, signal })
      return { type: 'computer.result', callId: m.callId, ok: true, ...r }
    }
    let text: string
    switch (m.tool) {
      case 'shell': {
        const timeoutMs = Math.min(Number(a.timeout_seconds ?? 300) * 1000, 3_600_000)
        const names = Array.isArray(a.secrets) ? a.secrets.map(String) : []
        if (names.length && !d.secretEnv) throw new HandError('BAD_PARAMS', 'chưa bật bí mật cho shell')
        const env = names.length ? await d.secretEnv!(m.botId, m.runId, names) : undefined
        const r = await call<{ exitCode: number; stdout: string; stderr: string; truncated: boolean; durationMs: number; timedOut: boolean }>(
          'shell.exec', { command: str(a.command, 'command'), cwd: a.cwd, timeoutMs, ...(env ? { env } : {}) }, timeoutMs)
        text = [
          `exit ${r.exitCode}${r.timedOut ? ' (hết giờ, đã dừng lệnh)' : ''} · ${(r.durationMs / 1000).toFixed(1)}s${r.truncated ? ' · output dài, chỉ giữ phần cuối' : ''}`,
          r.stdout ? `--- stdout ---\n${r.stdout}` : '',
          r.stderr ? `--- stderr ---\n${r.stderr}` : '',
        ].filter(Boolean).join('\n')
        break
      }
      case 'list_files': {
        const r = await call<{ entries: Array<{ path: string; type: string; size: number }>; truncated: boolean }>('fs.list', { path: a.path ?? '.', depth: a.depth ?? 1 })
        text = r.entries.map((e) => (e.type === 'dir' ? `${e.path}/` : `${e.path}  ${e.size} B`)).join('\n') + (r.truncated ? '\n… còn nữa, liệt kê thư mục con cụ thể hơn' : '') || '(trống)'
        break
      }
      case 'read_file': {
        const content = await readBotFile(d.manager, m, str(a.path, 'path'), signal)
        const offset = Number(a.offset ?? 0), limit = Number(a.limit ?? 400)
        await remember(String(a.path), content, offset, limit)
        text = numbered(content, offset, limit)
        break
      }
      case 'write_file': {
        const path = str(a.path, 'path'), content = String(a.content ?? '')
        const k = await keys(path)
        text = await withLock(k.lock, async () => {
          // Tệp đã có thì người gọi phải đã đọc đúng bản hiện tại; tệp mới thì ghi thẳng.
          const cur = await peek(path)
          // Tệp mà read_file không đọc nổi thì không có cách "đọc rồi ghi": cho ghi (vẫn dưới khoá), như trước khi có luật.
          if (cur && cur !== 'unreadable') {
            const seen = guard.seen.get(k.seen)
            if (seen === undefined) throw new HandError('CONFLICT', CONFLICT_UNREAD(path))
            if (seen !== hashOf(cur)) throw new HandError('CONFLICT', CONFLICT_CHANGED(path))
          }
          throwIfCancelled(signal, 'write_file')
          const r = await call<{ size: number }>('fs.write', { path, content, encoding: 'utf8', createDirs: true })
          guard.seen.set(k.seen, hashOf(Buffer.from(content, 'utf8')))
          return `Đã ghi ${path} (${r.size} B).`
        })
        break
      }
      case 'edit_file': {
        const path = str(a.path, 'path'), oldS = str(a.old_string, 'old_string'), newS = String(a.new_string ?? '')
        const k = await keys(path)
        text = await withLock(k.lock, async () => {
          const r = await call<{ content: string }>('fs.read', { path, encoding: 'utf8' })
          const count = r.content.split(oldS).length - 1
          if (count === 0) throw new HandError('BAD_PARAMS', 'không tìm thấy old_string trong tệp')
          if (count > 1 && !a.replace_all) throw new HandError('BAD_PARAMS', `old_string xuất hiện ${count} lần; thêm ngữ cảnh cho duy nhất hoặc đặt replace_all`)
          const next = a.replace_all ? r.content.split(oldS).join(newS) : r.content.replace(oldS, () => newS)
          throwIfCancelled(signal, 'edit_file')
          const before = hashOf(Buffer.from(r.content, 'utf8'))
          await call('fs.write', { path, content: next, encoding: 'utf8' })
          // Người gọi đang giữ bản mới nhất thì sau khi sửa vẫn mới nhất; đang giữ bản cũ thì không được nâng lên (chưa thấy phần người khác đổi).
          if (guard.seen.get(k.seen) === before) guard.seen.set(k.seen, hashOf(Buffer.from(next, 'utf8')))
          return `Đã sửa ${path} (${a.replace_all ? count : 1} chỗ).`
        })
        break
      }
      case 'search_files': {
        const r = await call<{ matches: Array<{ path: string; line: number; text: string }>; truncated: boolean }>('fs.search', { pattern: str(a.pattern, 'pattern'), path: a.path, glob: a.glob })
        text = r.matches.map((x) => `${x.path}:${x.line}: ${x.text}`).join('\n') + (r.truncated ? '\n… còn nữa, thu hẹp pattern' : '') || '(không có kết quả)'
        break
      }
      case 'attach_file': {
        const path = str(a.path, 'path')
        const src = await openMachineFile(d.manager, m, path, signal)
        if (src.size > CHAT_FILE_BYTES) throw new HandError('TOO_LARGE', 'Tệp vượt 50 MB, không gửi được vào chat.')
        const name = String(a.name ?? path.split('/').at(-1))
        const mime = MIME[name.split('.').at(-1)?.toLowerCase() ?? ''] ?? 'application/octet-stream'
        const meta = await saveFile((fn) => d.db.transaction(fn), d.master, { botId: m.botId, name, mime, size: src.size, createdBy: null, maxBytes: CHAT_FILE_BYTES }, src.chunks).catch((e: unknown) => {
          if (e instanceof HandError || e instanceof FileInputError) throw e
          // Lỗi thô của DB không đưa cho model.
          console.warn(`[tệp] attach_file lưu lỗi (${(e as Error).name})`)
          throw new HandError('INTERNAL', 'Không lưu được tệp vào chat, thử lại sau.')
        })
        await d.projector.attachFile(m.session ?? m.botId, m.runId, { fileId: meta.id, name: meta.name, mime: meta.mime, size: meta.size })
        text = `Đã gửi ${name} vào chat.`
        break
      }
      case 'publish_app': {
        // Fail-closed: thiếu scope cũng từ chối như khác space.
        const [b] = d.scope ? await d.db.select({ spaceId: schema.bot.spaceId }).from(schema.bot).where(eq(schema.bot.id, m.botId)) : []
        if (!b || `space:${b.spaceId}` !== d.scope) return { type: 'computer.result', callId: m.callId, ok: false, text: '[DENIED] bot không thuộc runner này' }
        const hasHtml = typeof a.html === 'string' && a.html !== ''
        const hasPath = typeof a.path === 'string' && a.path !== ''
        if (hasHtml === hasPath) throw new HandError('BAD_ARGS', 'Cần html hoặc path, không cả hai.')
        const title = str(a.title, 'title')
        if (title.length > 120) throw new HandError('BAD_ARGS', 'title tối đa 120 ký tự.')
        const rawAssets = Array.isArray(a.assets) ? a.assets : []
        if (rawAssets.length > 10) throw new HandError('TOO_MANY_ASSETS', 'Tối đa 10 tệp kèm.')
        let html = hasHtml ? String(a.html) : ''
        if (hasPath) {
          const p = String(a.path)
          if (!/\.html?$/i.test(p)) throw new HandError('BAD_ARGS', 'path phải là tệp .html hoặc .htm.')
          const raw = Buffer.from((await call<{ content: string }>('fs.read', { path: p, encoding: 'base64', length: APP_LIMITS.htmlMaxBytes + 1 })).content, 'base64')
          if (raw.length > APP_LIMITS.htmlMaxBytes) throw new HandError('TOO_LARGE', 'Trang quá 2 MB.')
          html = raw.toString('utf8')
        }
        const assets: Array<{ name: string; mime: string; data: Buffer }> = []
        let total = 0
        for (const ap of rawAssets) {
          const p = str(ap, 'assets')
          const name = (p.split(/[\\/]/).at(-1) ?? '').toLowerCase()
          if (!assetNameOk(name)) throw new HandError('BAD_ASSET', `Tên tệp kèm chưa đúng: ${name}`)
          const data = Buffer.from((await call<{ content: string }>('fs.read', { path: p, encoding: 'base64', length: APP_LIMITS.assetsMaxBytes - total + 1 })).content, 'base64')
          total += data.length
          if (total > APP_LIMITS.assetsMaxBytes) throw new HandError('ASSETS_TOO_LARGE', 'Tệp kèm tối đa 5 MB tổng.')
          assets.push({ name, mime: assetMime(name), data })
        }
        let data: AppBinding[] = []
        if (a.data !== undefined && a.data !== null) {
          const z = AppBindingZ.array().max(TABLE_LIMITS.bindings, `Mỗi trang chỉ đọc tối đa ${TABLE_LIMITS.bindings} nguồn dữ liệu.`).safeParse(a.data)
          if (!z.success) throw new HandError('BAD_ARGS', `data chưa đúng: ${z.error.issues[0]?.message ?? 'sai định dạng'}`)
          data = z.data
        }
        let r: { pageId: string; version: number; unchanged: boolean }
        try {
          r = await d.db.transaction(async (tx) => {
            const bindings = await resolveBindings(tx, b.spaceId, data)
            return publishVersion(tx, d.master, { botId: m.botId, slug: str(a.slug, 'slug'), title, html, assets, runId: m.runId ?? null, userId: null, bindings })
          })
        } catch (e) {
          if (e instanceof TableError) return { type: 'computer.result', callId: m.callId, ok: false, text: `[${e.code}] ${e.message}` }
          if (e instanceof AppError) return { type: 'computer.result', callId: m.callId, ok: false, text: `[${e.code}] ${e.message}` }
          throw e
        }
        const [page] = await d.db.select({ publicKey: schema.appPage.publicKey }).from(schema.appPage).where(eq(schema.appPage.id, r.pageId))
        if (!r.unchanged) await d.projector.postCard(m.session ?? m.botId, m.runId, { kind: 'app-preview', id: randomUUID(), pageId: r.pageId, title, version: r.version, public: !!page?.publicKey })
        // Trang chi tiết trong web (cần đăng nhập): /app/app-pages/<trang>.
        text = JSON.stringify({ ...r, previewUrl: `${(d.baseUrl ?? '').replace(/\/+$/, '')}/app/app-pages/${r.pageId}` })
        break
      }
      default:
        throw new HandError('BAD_PARAMS', `tool không hỗ trợ: ${String(m.tool)}`)
    }
    return { type: 'computer.result', callId: m.callId, ok: true, text }
  } catch (e) {
    const code = e instanceof HandError ? e.code : 'INTERNAL'
    return { type: 'computer.result', callId: m.callId, ok: false, text: `[${code}] ${(e as Error).message}` }
  } finally {
    screenDone?.()
  }
}
