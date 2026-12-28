import { execFile } from 'node:child_process'
import { existsSync, lstatSync, readdirSync, rmSync } from 'node:fs'
import { basename, join } from 'node:path'
import { promisify } from 'node:util'
import { runnerUserOf, type RunnerUser } from './runner-user.ts'

/** Tên thư mục dsh đặt cho một session id: ký tự ngoài [A-Za-z0-9._-] thành ~XXXX (mã hex in hoa). */
export function sessionDirName(sessionId: string): string {
  return [...sessionId].map((c) => (/[A-Za-z0-9._-]/.test(c) ? c : `~${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`)).join('')
}

/** Thư mục thật, không phải liên kết mềm: dọn đĩa không bao giờ đi theo liên kết ra ngoài. */
const isRealDir = (p: string) => { try { return lstatSync(p).isDirectory() } catch { return false } }
const dirs = (p: string) => (isRealDir(p) ? readdirSync(p).filter((n) => isRealDir(join(p, n))) : [])

/** Mọi thư mục chứa session của các runner: <dataDir>/runners/<space>/dsh-home/sessions/<thư mục làm việc>. */
export function sessionsRoots(dataDir: string): string[] {
  const runners = join(dataDir, 'runners')
  if (!existsSync(runners)) return []
  const out: string[] = []
  for (const r of dirs(runners)) {
    const base = join(runners, r, 'dsh-home', 'sessions')
    if (!isRealDir(join(runners, r, 'dsh-home'))) continue
    for (const ws of dirs(base)) out.push(join(base, ws))
  }
  return out
}

/** Thư mục session nhóm: bot-<bot>~007E<thread>~0023<segment>. Phiên riêng (bot-<bot>~0023…, bot-<bot>~002B<thread>~0023…) không có ~007E nên không khớp. */
const GROUP_DIR = /^bot-(.+?)~007E(.+)~0023(\d+)$/

/** Id hợp lệ cho một nửa khoá phiên: đúng bộ ký tự của id sinh ra (uuid), không rỗng, không dấu phân tách hay ký tự dsh mã hoá. Id lạ không bao giờ thành điều kiện xoá. */
export const SAFE_ID = /^[A-Za-z0-9_-]+$/
const okId = (id: string) => SAFE_ID.test(id)

/** Runner có uid riêng thì xoá bằng đúng uid đó: runtime (root) không đi theo liên kết mà runner có thể đã đặt. */
function remove(p: string, user?: RunnerUser) {
  if (!user) return rmSync(p, { recursive: true, force: true })
  // Không chờ: runner gửi SIGSTOP được cho rm chạy cùng uid, chờ đồng bộ sẽ treo cả runtime.
  execFile('rm', ['-rf', '--', p], { ...user, timeout: 30_000, killSignal: 'SIGKILL' }, (e) => { if (e) console.error('[session-dirs] xoá', p, e.message) })
}

/** Xoá đúng một thư mục session (đã khớp mẫu, nằm ngay trong gốc). Lỗi (đang bị khoá, mất quyền) thì ghi log, không ném. */
function removeDir(root: string, name: string): boolean {
  const p = join(root, name)
  if (!isRealDir(p)) return false
  // Uid lấy từ thư mục của space (runners/<space>), không từ p: runner thay được những gì bên trong.
  const user = runnerUserOf(join(root, '..', '..', '..'))
  // Kho kết quả tool dài (NC2) của phiên nằm ở <dsh-home>/results/<cùng tên thư mục>: xoá cùng lúc.
  const store = join(root, '..', '..', 'results', name)
  try { if (isRealDir(store)) remove(store, user) } catch (e) { console.error('[session-dirs] xoá kho kết quả', name, (e as Error).message) }
  try { remove(p, user); return true } catch (e) {
    console.error('[session-dirs] xoá', name, (e as Error).message)
    return false
  }
}

/** Xoá segment của cặp (bot, nhóm); `keepFrom` giữ segment từ số đó trở lên. Trả số thư mục đã xoá. */
export function removeGroupSession(dataDir: string, botId: string, threadId: string, keepFrom = Number.POSITIVE_INFINITY): number {
  // keepFrom NaN (segment hỏng) làm mọi phép so sánh sai và xoá hết: coi là không xoá gì.
  if (!okId(botId) || !okId(threadId) || Number.isNaN(keepFrom)) return 0
  const bot = sessionDirName(botId), thread = sessionDirName(threadId)
  let n = 0
  for (const root of sessionsRoots(dataDir)) {
    for (const name of readdirSync(root)) {
      const m = GROUP_DIR.exec(name)
      if (!m || m[1] !== bot || m[2] !== thread || Number(m[3]) >= keepFrom) continue
      if (removeDir(root, name)) n++
    }
  }
  return n
}

/** Thư mục session riêng của chủ bot: bot-<bot>~0023<segment>. Ba dạng tên đều khớp mẫu này (phần bot nuốt cả ~007E… và ~002B…), nên phải loại nhóm và tách dạng người trước. */
const PRIVATE_DIR = /^bot-(.+)~0023(\d+)$/
/** Thư mục session riêng của người khác chủ bot: bot-<bot>~002B<thread>~0023<segment>. */
const PERSON_DIR = /^bot-(.+?)~002B(.+)~0023(\d+)$/
/** Thư mục phiên khách (GĐ 6D): bot-<bot>~0021<thread>~0023<segment>. Xoá cùng phiên riêng khi xoá hẳn bot. */
const GUEST_DIR = /^bot-(.+?)~0021(.+)~0023(\d+)$/

/** Xoá mọi segment session riêng của bot, dạng chủ bot bot-<bot>~0023<seg>, dạng người bot-<bot>~002B<thread>~0023<seg> và dạng khách bot-<bot>~0021<thread>~0023<seg>. Không đụng session nhóm. Trả số thư mục đã xoá. */
export function removePrivateSession(dataDir: string, botId: string): number {
  if (!okId(botId)) return 0
  const want = sessionDirName(botId)
  let n = 0
  for (const root of sessionsRoots(dataDir)) {
    for (const name of readdirSync(root)) {
      if (GROUP_DIR.test(name)) continue
      const p = PERSON_DIR.exec(name) ?? GUEST_DIR.exec(name)
      const owner = p ? p[1] : PRIVATE_DIR.exec(name)?.[1]
      if (owner !== want) continue
      if (removeDir(root, name)) n++
    }
  }
  return n
}

/** Xoá mọi segment của một phiên khách (bot-<bot>~0021<thread>~0023<seg>): hội thoại kênh bị xoá, nhóm bị từ chối hay đổi bot. Trả số thư mục đã xoá. */
export function removeGuestSession(dataDir: string, botId: string, threadId: string): number {
  if (!okId(botId) || !okId(threadId)) return 0
  const bot = sessionDirName(botId), thread = sessionDirName(threadId)
  let n = 0
  for (const root of sessionsRoots(dataDir)) {
    for (const name of readdirSync(root)) {
      const m = GUEST_DIR.exec(name)
      if (!m || m[1] !== bot || m[2] !== thread) continue
      if (removeDir(root, name)) n++
    }
  }
  return n
}

const removeExec = promisify(execFile)
/** Như `remove` nhưng chờ xoá xong. Trò chuyện mật không báo đã xoá khi chữ còn trên đĩa; rm treo thì hết hạn và ném lỗi. */
async function removeNow(p: string, user?: RunnerUser): Promise<void> {
  if (!user) return rmSync(p, { recursive: true, force: true })
  await removeExec('rm', ['-rf', '--', p], { ...user, timeout: 30_000, killSignal: 'SIGKILL' })
}

/** Thư mục kho kết quả (NC2) đi cặp với một gốc session: <dsh-home>/results. */
const resultsOf = (root: string) => join(root, '..', '..', 'results')

/** Tên thư mục phiên riêng theo người ở một gốc, gộp cả tên chỉ còn trong kho kết quả. */
function personDirs(root: string): Array<{ name: string; bot: string; thread: string }> {
  return [...new Set([...readdirSync(root), ...dirs(resultsOf(root))])].flatMap((name) => {
    const m = PERSON_DIR.exec(name)
    return m ? [{ name, bot: m[1]!, thread: m[2]! }] : []
  })
}

/** Xoá kho kết quả trước, thư mục session sau: kho lỗi thì thư mục còn đó cho vòng quét sau. Trả false nếu không xoá được. */
async function removePersonDir(root: string, name: string): Promise<boolean> {
  const user = runnerUserOf(join(root, '..', '..', '..'))
  let found = false
  try {
    for (const p of [join(resultsOf(root), name), join(root, name)]) {
      if (!isRealDir(p)) continue
      await removeNow(p, user)
      found = true
    }
  } catch (e) {
    console.error('[session-dirs] xoá', name, (e as Error).name)
    return false
  }
  return found
}

/** Xoá mọi segment của một phiên riêng theo người (bot-<bot>~002B<thread>~0023<seg>) và chờ xong. Trả số tên đã xoá. */
export async function removePersonSession(dataDir: string, botId: string, threadId: string): Promise<number> {
  if (!okId(botId) || !okId(threadId)) return 0
  const bot = sessionDirName(botId), thread = sessionDirName(threadId)
  let n = 0
  for (const root of sessionsRoots(dataDir)) {
    for (const d of personDirs(root)) if (d.bot === bot && d.thread === thread && await removePersonDir(root, d.name)) n++
  }
  return n
}

/**
 * Xoá thư mục phiên riêng theo người mà thread không còn trong DB (runtime chết giữa lúc xoá). Liệt kê thư mục trước, hỏi DB sau: thread vừa tạo luôn có dòng.
 * `alive` ném lỗi thì cả vòng dừng, không coi là "không còn thread nào".
 */
export async function sweepPersonSessions(dataDir: string, alive: (threadIds: string[]) => Promise<string[]>, removed?: (spaceId: string) => void): Promise<number> {
  const found = sessionsRoots(dataDir).flatMap((root) => personDirs(root).filter((d) => okId(d.thread)).map((d) => ({ root, ...d })))
  if (!found.length) return 0
  const live = new Set(await alive([...new Set(found.map((d) => d.thread))]))
  let n = 0
  // Gốc session là runners/<space>/dsh-home/sessions/<thư mục làm việc>.
  for (const d of found) if (!live.has(d.thread) && await removePersonDir(d.root, d.name)) { n++; removed?.(basename(join(d.root, '..', '..', '..'))) }
  return n
}

/** Tệp chỉ mục tìm lịch sử của một space (profile.ts: session-query-sqlite) và các tệp đi kèm. */
const indexFiles = (dataDir: string, spaceId: string) => ['', '-wal', '-shm', '-journal'].map((x) => join(dataDir, 'runners', spaceId, 'dsh-home', `session-query.sqlite${x}`))
export const hasSearchIndex = (dataDir: string, spaceId: string) => okId(spaceId) && isRealDir(join(dataDir, 'runners', spaceId, 'dsh-home')) && indexFiles(dataDir, spaceId).some((p) => existsSync(p))

/** Xoá chỉ mục tìm lịch sử (dữ liệu dẫn xuất, dsh dựng lại ở lần tìm sau). Chỉ gọi khi runner của space không chạy. */
export async function dropSearchIndex(dataDir: string, spaceId: string): Promise<void> {
  if (!okId(spaceId) || !isRealDir(join(dataDir, 'runners', spaceId, 'dsh-home'))) return
  const user = runnerUserOf(join(dataDir, 'runners', spaceId))
  for (const p of indexFiles(dataDir, spaceId)) await removeNow(p, user)
}

/** Lúc khởi động: xoá session riêng của các bot đã xoá hẳn. Session nhóm của chúng do sweepGroupSessions xoá (đã rời nhóm). */
export function sweepDeletedBots(dataDir: string, botIds: string[], removed?: (botId: string) => void): number {
  return botIds.reduce((n, id) => {
    const k = removePrivateSession(dataDir, id)
    if (k) removed?.(id)
    return n + k
  }, 0)
}

/** Lúc khởi động: cặp không còn trong `live` thì xoá hết; cặp còn sống giữ segment hiện tại và ngay trước. Khoá của `live` là `${botId}~${threadId}`. */
export function sweepGroupSessions(dataDir: string, live: Map<string, number>): number {
  const cur = new Map<string, number>()
  for (const [k, seg] of live) {
    const [b, t, ...rest] = k.split('~')
    if (!b || !t || rest.length) continue
    cur.set(`${sessionDirName(b)}\n${sessionDirName(t)}`, seg)
  }
  let n = 0
  for (const root of sessionsRoots(dataDir)) {
    for (const name of readdirSync(root)) {
      const m = GROUP_DIR.exec(name)
      if (!m) continue
      const seg = cur.get(`${m[1]}\n${m[2]}`)
      if (seg !== undefined && Number(m[3]) >= seg - 1) continue
      if (removeDir(root, name)) n++
    }
  }
  return n
}
