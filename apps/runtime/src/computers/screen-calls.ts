import { putFile, recordComputerEvent, type ComputerEventKind, type Db } from '@aris/db'
import { throwIfCancelled } from './cancel.ts'
import { HandError } from './hub.ts'
import type { Leases } from './lease.ts'
import type { ComputerManager } from './manager.ts'
import type { Screens } from './screen-owner.ts'
import { privateSession, type SessionKey } from '../session-key.ts'

export const SCREEN_TOOLS = ['browser_navigate', 'browser_snapshot', 'browser_act', 'computer_observe', 'computer_act', 'open_path', 'launch_app'] as const
export type ScreenTool = (typeof SCREEN_TOOLS)[number]
export const isScreenTool = (t: string): t is ScreenTool => (SCREEN_TOOLS as readonly string[]).includes(t)

export interface ScreenDeps {
  manager: Pick<ComputerManager, 'call' | 'forBot'>
  db: Db
  master: Buffer
  hasVision: (botId: string) => Promise<boolean>
  describe: (botId: string, jpegB64: string) => Promise<string>
  record?: typeof recordComputerEvent
  saveFrame?: (botId: string, jpeg: Buffer) => Promise<string>
  /** Takeover: lệnh màn hình chờ khi người đang giữ máy. */
  leases?: Pick<Leases, 'waitFree'>
  /** Một Chromium mỗi bot: phiên đầu dùng giữ tới hết lượt. Phải vào trước khi chờ người cầm máy hay đụng máy. */
  screens?: Screens
  /** GĐ 4: lượt của việc nền thì nhường màn hình cho phiên khác của bot. */
  isWorkRun?: (runId: string) => Promise<boolean>
}

/** Vào màn hình cho một lời gọi; gọi hàm trả về khi lời gọi xong. */
export async function enterScreen(d: Pick<ScreenDeps, 'screens' | 'isWorkRun'>, botId: string, session: SessionKey, runId: string | undefined, signal: AbortSignal | undefined, tool: string): Promise<(() => void) | undefined> {
  if (!d.screens) return undefined
  const done = !(runId && await d.isWorkRun?.(runId))
    ? await d.screens.enter(botId, session, signal)
    : await d.screens.enter(botId, session, signal, {
      yields: true,
      blind: tool === 'browser_act' || tool === 'computer_act' || tool === 'fill_secret',
      reads: tool === 'browser_navigate' || tool === 'browser_snapshot' || tool === 'computer_observe',
    })
  return done as (() => void) | undefined
}
export interface ScreenOut { text: string; image?: { data: string; mediaType: 'image/jpeg' } }

interface Snap { url: string; title: string; tabs?: Array<{ id: string; title: string; active: boolean }>; elements: Array<{ ref: string; role: string; name: string; value?: string }>; truncated: boolean; text: string; note?: string }
interface Capture { jpeg: string; same: boolean }

const KIND: Record<ScreenTool, ComputerEventKind> = {
  browser_navigate: 'navigate', browser_snapshot: 'snapshot', browser_act: 'act', computer_observe: 'observe', computer_act: 'input', open_path: 'launch', launch_app: 'launch',
}

/** 6 lời gọi gần nhất của mỗi bot, để nhận ra bot lặp một việc mà màn không đổi. */
const recent = new Map<string, Array<{ sig: string; same: boolean }>>()
export const resetScreenHistory = () => recent.clear()

function renderSnap(s: Snap): string {
  const els = s.elements.map((e) => `[${e.ref}] ${e.role} "${e.name}"${e.value !== undefined ? ` = ${e.value}` : ''}`).join('\n')
  const tabs = (s.tabs?.length ?? 0) > 1 ? `\nTab: ${s.tabs!.map((t) => `${t.active ? '*' : ''}${t.id.slice(0, 8)} ${t.title}`).join(' | ')}` : ''
  return [
    `Trang: ${s.title || '(không tiêu đề)'} — ${s.url}${tabs}`,
    s.note ? `Lưu ý: ${s.note}` : '',
    `Phần tử bấm/nhập được${s.truncated ? ' (80 phần tử đầu)' : ''}:\n${els || '(không có)'}`,
    s.text ? `Chữ trên trang:\n${s.text}` : '',
  ].filter(Boolean).join('\n\n')
}

/** Che chữ bí mật trước khi ghi nhật ký thao tác. */
function redact(tool: ScreenTool, args: Record<string, unknown>): Record<string, unknown> {
  if (tool === 'browser_act' && args.secret) return { ...args, text: '•••' }
  if (tool === 'computer_act' && Array.isArray(args.actions)) {
    return { ...args, actions: args.actions.map((a: Record<string, unknown>) => (a?.secret ? { ...a, text: '•••' } : a)) }
  }
  return args
}

export async function handleScreenCall(d: ScreenDeps, m: { botId: string; /** Phiên gọi: để thẻ duyệt máy ngoài đăng đúng thread và để biết phiên nào đang giữ màn hình. Thiếu thì coi là phiên riêng của bot. */ session?: SessionKey; runId?: string; tool: ScreenTool; args: Record<string, unknown>; external?: boolean; signal?: AbortSignal }): Promise<ScreenOut> {
  // Vào màn hình trước hết: phiên khác của bot đang dùng thì chờ rồi báo bận, không điều hướng chen vào giữa lượt của họ.
  const done = await enterScreen(d, m.botId, m.session ?? privateSession(m.botId), m.runId, m.signal, m.tool)
  try { return await screenCall(d, m) } finally { done?.() }
}

async function screenCall(d: ScreenDeps, m: Parameters<typeof handleScreenCall>[1]): Promise<ScreenOut> {
  const a = m.args ?? {}
  const botId = m.botId
  const call = <T>(method: string, params: Record<string, unknown>, timeoutMs = 60_000) => d.manager.call<T>(botId, method, { ...params, botId }, timeoutMs, { runId: m.runId, session: m.session, external: m.external, signal: m.signal })
  const waited = await d.leases?.waitFree(botId)
  // Bị huỷ trong lúc người đang cầm máy: người trả máy rồi cũng không chạy thao tác này nữa.
  throwIfCancelled(m.signal, m.tool)
  const lead = waited ? `${waited.userName} đã điều khiển máy ${waited.minutes} phút${waited.note ? `. Lời nhắn: ${waited.note}` : ''}. Màn hình hiện tại có thể đã khác trước.\n\n` : ''
  let out: ScreenOut
  let same = false
  let frame: string | undefined
  let meta: Record<string, unknown> = {}

  // Bot chủ động xem (computer_observe) thì luôn có ảnh mới; sau computer_act thì bỏ khung trùng để đỡ token.
  const observe = async (prefix: string, force: boolean): Promise<ScreenOut> => {
    const c = await call<Capture>('screen.capture', { force })
    same = c.same
    if (c.same) return { text: `${prefix}Màn hình không đổi so với lần xem trước.` }
    frame = c.jpeg
    if (await d.hasVision(botId)) return { text: `${prefix}Ảnh màn hình 1024×640:`, image: { data: c.jpeg, mediaType: 'image/jpeg' } }
    return { text: `${prefix}${await d.describe(botId, c.jpeg)}` }
  }

  switch (m.tool) {
    case 'browser_navigate': {
      if (typeof a.url !== 'string' || !a.url) throw new HandError('BAD_PARAMS', 'thiếu url')
      const nav = await call<{ url: string; title: string; note?: string }>('browser.navigate', { url: a.url }, 45_000)
      const s = await call<Snap>('browser.snapshot', {})
      meta = { url: nav.url, title: nav.title }
      out = { text: renderSnap({ ...s, note: nav.note ?? s.note }) }
      break
    }
    case 'browser_snapshot': {
      const s = await call<Snap>('browser.snapshot', {})
      meta = { url: s.url, title: s.title }
      out = { text: renderSnap(s) }
      break
    }
    case 'browser_act': {
      // fill chỉ dành cho fill_secret (điền thẳng, không qua bàn phím): model không được gọi.
      if (a.action === 'fill') throw new HandError('BAD_PARAMS', 'action fill không dùng được ở đây')
      const r = await call<{ url: string; title: string; note?: string }>('browser.act', { ref: a.ref, action: a.action, text: a.text, key: a.key, tabId: a.tab_id })
      const s = await call<Snap>('browser.snapshot', {})
      meta = { url: r.url, title: r.title }
      out = { text: `Đã ${a.action}${a.ref ? ` ${a.ref}` : ''}.\n\n${renderSnap({ ...s, note: r.note ?? s.note })}` }
      break
    }
    case 'computer_observe':
      out = await observe('', true)
      break
    case 'computer_act': {
      const r = await call<{ done: number }>('input.act', { actions: a.actions })
      out = await observe(`Đã làm ${r.done} thao tác. `, false)
      break
    }
    case 'open_path': {
      if (typeof a.path !== 'string' || !a.path) throw new HandError('BAD_PARAMS', 'thiếu path')
      await call('screen.launch', { path: a.path })
      out = { text: `Đã mở ${a.path} trên màn hình. Gọi computer_observe để xem.` }
      break
    }
    case 'launch_app': {
      if (typeof a.app !== 'string' || !a.app) throw new HandError('BAD_PARAMS', 'thiếu app')
      await call('screen.launch', { app: a.app })
      out = { text: `Đã mở ${a.app}. Gọi computer_observe để xem.` }
      break
    }
  }

  // Chống lặp: cùng một lời gọi 3 lần liền mà màn không đổi thì nhắc bot đổi cách.
  const sig = `${m.tool}:${JSON.stringify(a)}`
  const h = recent.get(botId) ?? []
  const snapSame = m.tool.startsWith('browser_') && h.at(-1)?.sig === sig
  h.push({ sig, same: same || snapSame })
  if (h.length > 6) h.shift()
  recent.set(botId, h)
  const last3 = h.slice(-3)
  if (last3.length === 3 && last3.every((x) => x.sig === sig) && last3.slice(1).every((x) => x.same)) {
    out.text += '\n\nBạn đã làm việc này 3 lần mà màn hình không đổi. Thử cách khác (phần tử khác, phím khác, cuộn trang) hoặc hỏi người dùng.'
  }

  out.text = lead + out.text

  // Ghi nhật ký thao tác (lỗi ghi không làm hỏng lời gọi của bot).
  try {
    const computerId = await d.manager.forBot(botId)
    const frameFileId = frame && d.saveFrame ? await d.saveFrame(botId, Buffer.from(frame, 'base64')) : null
    const record = d.record ?? recordComputerEvent
    await d.db.transaction((tx) => record(tx, d.master, { computerId, botId, runId: m.runId ?? null, kind: KIND[m.tool], data: { tool: m.tool, args: redact(m.tool, a), ok: true, ...meta }, frameFileId }))
  } catch { /* nhật ký là phụ */ }
  return out
}

/** Lưu ảnh mốc thành file của bot (không ai tạo, ẩn khỏi chat cho tới khi xem lại phiên ở 2C). */
export const frameSaver = (db: Db, master: Buffer) => async (botId: string, jpeg: Buffer) =>
  (await db.transaction((tx) => putFile(tx, master, { botId, name: `man-hinh-${Date.now()}.jpg`, mime: 'image/jpeg', data: jpeg, createdBy: null }))).id
