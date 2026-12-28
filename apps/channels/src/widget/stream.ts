import { createHash, randomBytes } from 'node:crypto'
import { and, asc, eq, gt, notInArray, sql } from 'drizzle-orm'
import { inWorkHours } from '@aris/contracts/channels'
import { encodeSse } from '@aris/contracts/public-api'
import { WIDGET_LIMITS, type WidgetEvent } from '@aris/contracts/widget'
import { listEvents, ownerTimezone, schema, type ChannelRow } from '@aris/db'
import type { Deps } from '../deps.ts'
import { DeltaGate } from './delta.ts'
import { msgOrderKey, selectWidgetMessages } from './history.ts'
import type { WidgetHub } from './hub.ts'
import { signToken, verifyToken } from './sign.ts'

// ---------- Vé SSE ----------

/** Vé đã dùng (trong bộ nhớ tiến trình): giữ tới khi vé hết hạn, quá hạn thì tự quên (vé hết hạn đã bị từ chối bằng chữ ký). */
export class TicketBook {
  private used = new Map<string, number>()
  get size(): number { return this.used.size }
  /** true: lần dùng đầu; false: đã dùng. */
  use(id: string, exp: number, now: number): boolean {
    for (const [k, e] of this.used) if (e < now) this.used.delete(k)
    if (this.used.has(id)) return false
    this.used.set(id, exp)
    return true
  }
}

/**
 * Vé = `<id channel_contact>.<nonce>.<hạn ms>.<HMAC(channelId, contactId, nonce, hạn)>`; mã khách (gốc hay băm) không nằm trong URL.
 * Nonce ngẫu nhiên: hai vé xin cùng một mili giây vẫn khác nhau (vé là một lần).
 */
export function issueTicket(secret: string, channelId: string, contactId: string, now: number): string {
  const nonce = randomBytes(12).toString('base64url')
  return `${contactId}.${nonce}.${signToken(secret, [channelId, contactId, nonce], now + WIDGET_LIMITS.ticketTtlMs)}`
}

/** Kiểm vé, đánh dấu đã dùng. Trả id channel_contact hoặc null. */
export function redeemTicket(secret: string, channelId: string, ticket: string, now: number, book: TicketBook): string | null {
  const parts = ticket.split('.')
  if (parts.length !== 4 || parts.some((p) => !p)) return null
  const [contactId, nonce, exp, sig] = parts as [string, string, string, string]
  if (!verifyToken(secret, `${exp}.${sig}`, [channelId, contactId, nonce], now)) return null
  // Khoá theo (liên hệ, nonce): mọi cách viết khác của cùng một vé đều là một vé.
  return book.use(`${contactId}|${nonce}`, Number(exp), now) ? contactId : null
}

// ---------- Con trỏ ----------

type MsgPos = { at: string; id: string }
/**
 * Con trỏ ghép: tin `(createdAt ms, id)`, seq sự kiện và nhãn thread hệ thống mà seq đó thuộc về (`t`: seq đánh riêng từng thread,
 * đổi bot thì thread hệ thống đổi và seq bắt đầu lại). Nhãn là 8 ký tự hex đầu của băm id thread, không lộ id.
 */
export type Cursor = { m: MsgPos | null; e: number | null; t?: string | null }
export const threadTag = (threadId: string): string => createHash('sha256').update(threadId).digest('hex').slice(0, 8)

export function parseCursor(raw: string | null | undefined): Cursor {
  const c: Cursor = { m: null, e: null, t: null }
  for (const part of (raw ?? '').split('|')) {
    if (part.startsWith('m:')) {
      const rest = part.slice(2), i = rest.lastIndexOf(':')
      const at = rest.slice(0, i), id = rest.slice(i + 1)
      // id rỗng: con trỏ giữ ngay trước tin ra đang gửi (`m:<mốc>:`), lấy mọi tin từ mốc đó.
      if (i > 0 && !Number.isNaN(Date.parse(at))) c.m = { at: new Date(at).toISOString(), id }
    } else if (part.startsWith('e:')) {
      const n = Number(part.slice(2))
      if (Number.isSafeInteger(n) && n >= 0) c.e = n
    } else if (part.startsWith('t:')) {
      const t = part.slice(2)
      if (/^[0-9a-f]{8}$/.test(t)) c.t = t
    }
  }
  return c
}

export const cursorId = (c: Cursor): string => [c.m ? `m:${c.m.at}:${c.m.id}` : null, c.e != null ? `e:${c.e}` : null, c.t ? `t:${c.t}` : null].filter(Boolean).join('|')
const before = (a: MsgPos, b: MsgPos) => a.at < b.at || (a.at === b.at && a.id < b.id)

/**
 * Con trỏ tin phát ra: không vượt qua tin ra đang gửi sớm nhất mà khung CHƯA nhận (`blockers` xếp theo thứ tự tin).
 * Tin chặn đã phát (gửi xong ngay sau lúc đọc chặn, kịp lọt vào lượt đọc tin) bỏ qua, xét tin chặn kế tiếp.
 */
export function heldCursor(last: MsgPos | null, blockers: MsgPos[], sent: { has(id: string): boolean }): MsgPos | null {
  const b = blockers.find((x) => !sent.has(x.id))
  return b && last && !before(last, b) ? { at: b.at, id: '' } : last
}

// ---------- Luồng ----------

const MSG_PAGE = 100
const EVENT_PAGE = 200
/** Tin ra chưa gửi xong trong khoảng này giữ con trỏ lại (nối lại thì phát bù khi nó gửi xong). */
const INFLIGHT_MS = 15 * 60_000
/** Tin ra hiện muộn (duyệt nháp, gửi chậm) vẫn được phát nếu tạo trong khoảng này trước con trỏ (khi luồng đang mở). */
const LATE_MS = 24 * 3_600_000
/** Lượt xong mà chưa có tin bot trong chừng này: coi như lượt im lặng, khung xoá bản đang chạy. */
const SILENT_AFTER_MS = 5_000
const WAIT_MS = 25_000

const posOf = (m: { createdAt: string; id: string }): MsgPos => ({ at: m.createdAt, id: m.id })
const afterPos = (p: MsgPos) => sql`(${msgOrderKey()}, ${schema.channelMessage.id}) > (${p.at}::timestamptz, ${p.id})`

type WidgetState = Extract<WidgetEvent, { type: 'thread.state' }>['state']

/** Chờ báo của hub cho một trong các khoá (hoặc hết giờ, hoặc ngắt). Đăng ký TRƯỚC khi đọc DB để không lỡ báo đến giữa chừng. */
function arm(hub: WidgetHub | undefined, keys: Array<string | null>, signal: AbortSignal) {
  let fire!: () => void
  const p = new Promise<void>((r) => { fire = r })
  const armed = new Set<string>()
  const offs: Array<() => void> = []
  /** Nghe thêm một khoá (thread hệ thống vừa sinh giữa vòng): gọi TRƯỚC khi đọc sự kiện của khoá đó. */
  const add = (k: string | null) => { if (!k || !hub || armed.has(k)) return; armed.add(k); offs.push(hub.on(k, () => fire())) }
  keys.forEach(add)
  const onAbort = () => fire()
  signal.addEventListener('abort', onAbort)
  return {
    add,
    wait: async (ms: number) => {
      // Không có hub (test đơn vị, chạy rời): thăm dò thưa.
      const t = setTimeout(() => fire(), hub ? ms : Math.min(ms, 2_000))
      await p
      clearTimeout(t)
    },
    done: () => { offs.forEach((f) => f()); signal.removeEventListener('abort', onAbort) },
  }
}

/**
 * Sự kiện SSE của một khách: tin khách thấy (luật chung với lịch sử), chữ đang chạy đã che (chỉ `thread.progress`, không bao giờ đọc chữ gốc
 * của model; không có khi kênh bật duyệt trước khi gửi), `message.replaced`, `typing`, `thread.state`; `stream.closed` khi kênh ngắt hay đổi khoá. `id` mỗi sự kiện là con trỏ ghép để nối lại (`stream.closed` không có id).
 */
export async function* streamWidget(d: Deps, ch: ChannelRow, hash: string, after: Cursor, signal: AbortSignal): AsyncGenerator<{ id: string; event: WidgetEvent }> {
  const T = schema.channelThread, M = schema.channelMessage, O = schema.channelOutbox, C = schema.channel
  const loadThread = async () => (await d.sys.select({ id: T.id, arisThreadId: T.arisThreadId, state: T.state, staffTypingUntil: T.staffTypingUntil, turnStartedAt: T.turnStartedAt })
    .from(T).where(and(eq(T.channelId, ch.id), eq(T.externalId, hash))))[0]
  let th = await loadThread()
  if (!th) return
  const threadId = th.id
  const tz = ch.hoursFrom && ch.hoursTo ? await ownerTimezone(d.sys, ch.ownerId) : null

  /** `last`: tin cuối đã phát (đọc tiếp từ đây); `cur.m` phát ra ngoài có thể lùi về trước tin ra đang gửi dở. */
  let last: MsgPos | null = after.m
  if (!last) {
    const [m] = await selectWidgetMessages(d, ch, threadId, { order: 'desc', limit: 1, visitor: hash })
    last = m ? posOf(m) : null
  }
  // Con trỏ sự kiện của thread hệ thống khác (đổi bot từ lần nối trước): seq không so được, coi như chưa có.
  let evSeq = after.e != null && after.t && (!th.arisThreadId || after.t !== threadTag(th.arisThreadId)) ? null : after.e
  if (evSeq == null) {
    evSeq = 0
    if (th.arisThreadId) {
      const [r] = await d.sys.select({ s: sql<number>`coalesce(max(${schema.event.seq}), 0)::int` }).from(schema.event).where(eq(schema.event.threadId, th.arisThreadId))
      evSeq = r?.s ?? 0
    }
  }
  /** Thread hệ thống mà `cur.e` thuộc về. */
  let evThread = th.arisThreadId
  const cur: Cursor = { m: last, e: evSeq, t: evThread ? threadTag(evThread) : null }
  /** Tin đã phát (hoặc coi như khách đã có) trong khoảng hiện muộn: id → mốc. */
  const sent = new Map<string, string>()
  const lateWhere = (p: MsgPos) => and(eq(M.direction, 'out'), sql`${M.createdAt} > ${p.at}::timestamptz - interval '24 hours'`, sql`not ${afterPos(p)}`,
    sent.size ? notInArray(M.id, [...sent.keys()]) : undefined)
  // Tin ra đã hiện trước con trỏ (trong khoảng hiện muộn) coi như khách đã có: chỉ tin hiện muộn SAU lúc này mới phát bù.
  if (last) for (const m of await selectWidgetMessages(d, ch, threadId, { where: lateWhere(last), order: 'asc', limit: 1000, visitor: hash })) sent.set(m.id, m.createdAt)

  const gate = new DeltaGate()
  /** Lượt đã phát chữ đang chạy mà chưa có tin chính thức; `endAt`: lúc thấy lượt xong (đếm 5 giây lượt im lặng). */
  const open = new Map<string, { endAt: number | null }>()
  /** Lượt cuối có `thread.progress` mà chưa được thay bằng tin bot. */
  let lastTurn: string | null = null
  let prev: { state?: WidgetState; staff: boolean; bot: boolean } = { staff: false, bot: false }

  /** Tin ra còn đang gửi (chưa sent/failed) tạo gần đây: con trỏ phát ra không vượt qua nó. Đọc một lần mỗi vòng. */
  let blk: MsgPos[] = []
  const loadBlocker = async () => {
    blk = await d.sys.select({ at: sql<string>`to_char(${msgOrderKey()} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`, id: M.id }).from(M)
      .innerJoin(O, eq(O.messageId, M.id))
      .where(and(eq(M.threadId, threadId), eq(M.direction, 'out'), eq(M.draft, false), notInArray(O.state, ['sent', 'failed']), gt(M.createdAt, new Date(d.now().getTime() - INFLIGHT_MS))))
      .orderBy(asc(msgOrderKey()), asc(M.id)).limit(MSG_PAGE)
  }
  const emitCursor = (): string => {
    cur.m = heldCursor(last, blk, sent)
    return cursorId(cur)
  }

  while (!signal.aborted) {
    const waiter = arm(d.widgetHub, [threadId, th.arisThreadId], signal)
    let busy = false
    try {
      const [c] = await d.sys.select({ status: C.status, approve: C.approveBeforeSend, key: C.publicKey }).from(C).where(eq(C.id, ch.id))
      // Kênh ngắt hoặc đã đổi khoá (mã nhúng cũ ngừng chạy ngay): báo lý do làm sự kiện cuối (khung không nối lại) rồi đóng luồng.
      if (!c || c.status !== 'connected' || c.key !== ch.publicKey) {
        yield { id: '', event: { type: 'stream.closed', reason: c && c.status === 'connected' ? 'key_rotated' : 'channel_off' } }
        return
      }
      th = (await loadThread()) ?? th
      // Lượt khách đầu tiên: thread hệ thống sinh sau lúc gắn người nghe (trigger aris_thread_id đánh thức vòng này); nghe luôn báo của nó.
      waiter.add(th.arisThreadId)
      // Thread hệ thống đổi (đổi bot) khi luồng đang mở: seq của thread mới bắt đầu lại, đọc từ đầu thread mới.
      // Kể cả từ chưa có thread (con trỏ cũ không nhãn mang seq không thuộc thread nào): mọi sự kiện của thread mới đều chưa phát.
      // Lượt đang chạy của thread cũ không còn tin chính thức nào tới qua thread này: khung xoá bản đang chạy.
      if (th.arisThreadId && th.arisThreadId !== evThread) {
        cur.e = 0; lastTurn = null
        evThread = th.arisThreadId; cur.t = threadTag(evThread)
        for (const turn of [...open.keys()]) { open.delete(turn); gate.reset(turn); yield { id: emitCursor(), event: { type: 'message.replaced', turnId: turn, id: null } } }
        gate.clear()
      }
      // Đọc tin chặn TRƯỚC khi đọc tin: tin gửi xong sau lúc này hoặc hiện trong lượt đọc (vào `sent`, heldCursor bỏ qua), hoặc vẫn còn trong danh sách chặn.
      await loadBlocker()

      // 1. Tin ra hiện muộn (duyệt nháp, gửi chậm) rồi tin mới sau con trỏ.
      const late = last ? await selectWidgetMessages(d, ch, threadId, { where: lateWhere(last), order: 'asc', limit: MSG_PAGE, visitor: hash }) : []
      const fresh = (await selectWidgetMessages(d, ch, threadId, { where: last ? afterPos(last) : undefined, order: 'asc', limit: MSG_PAGE, visitor: hash })).filter((m) => !sent.has(m.id))
      if (fresh.length >= MSG_PAGE || late.length >= MSG_PAGE) busy = true
      for (const m of [...late, ...fresh]) {
        sent.set(m.id, m.createdAt)
        if (!last || before(last, posOf(m))) last = posOf(m)
        const id = emitCursor()
        yield { id, event: { type: 'message.created', ...m } }
        if (m.sender === 'bot' && !c.approve) {
          // Lượt đang mở cũ nhất; không còn lượt mở thì lượt cuối gate thấy (khung xoá bản nháp cũ nếu còn).
          const turn = open.keys().next().value ?? lastTurn
          lastTurn = null
          if (turn) { open.delete(turn); gate.reset(turn); yield { id, event: { type: 'message.replaced', turnId: turn, id: m.id } } }
        }
      }
      // Quên tin đã ra khỏi khoảng hiện muộn.
      if (last) { const floor = new Date(Date.parse(last.at) - LATE_MS).toISOString(); for (const [id, at] of sent) if (at < floor) sent.delete(id) }

      // 2. Chữ đang chạy (đã che ở projector) của thread hệ thống.
      if (th.arisThreadId) {
        const evs = await d.sys.transaction((tx) => listEvents(tx, d.master, { threadId: th!.arisThreadId!, afterSeq: cur.e ?? 0, limit: EVENT_PAGE }))
        if (evs.length >= EVENT_PAGE) busy = true
        for (const e of evs) {
          cur.e = e.seq
          if (c.approve) continue
          const ev = e.event
          if (ev.type === 'thread.progress') {
            lastTurn = ev.runId
            const t = gate.push(ev.runId, ev.delta)
            if (t) {
              if (!open.has(ev.runId)) open.set(ev.runId, { endAt: null })
              yield { id: emitCursor(), event: { type: 'message.delta', turnId: ev.runId, text: t } }
            }
          } else if (ev.type === 'run.completed' || ev.type === 'run.cancelled') {
            const o = open.get(ev.runId)
            if (o) o.endAt = d.now().getTime()
            else gate.reset(ev.runId)
          } else if (ev.type === 'run.failed') {
            gate.reset(ev.runId)
            if (open.delete(ev.runId)) yield { id: emitCursor(), event: { type: 'message.replaced', turnId: ev.runId, id: null } }
          }
        }
      }
      // Lượt xong 5 giây mà không có tin bot: lượt im lặng hoặc bị chặn, khung xoá bản đang chạy.
      let nextWake = WAIT_MS
      for (const [turn, o] of [...open]) {
        if (o.endAt == null) continue
        const left = o.endAt + SILENT_AFTER_MS - d.now().getTime()
        if (left <= 0) { open.delete(turn); gate.reset(turn); yield { id: emitCursor(), event: { type: 'message.replaced', turnId: turn, id: null } } }
        else nextWake = Math.min(nextWake, left)
      }

      // 3. Trạng thái: gõ chữ, trạng thái hội thoại (so với lần trước của luồng này).
      const now = d.now()
      const staff = !!th.staffTypingUntil && th.staffTypingUntil > now
      if (staff) nextWake = Math.min(nextWake, Math.max(1_000, th.staffTypingUntil!.getTime() - now.getTime()))
      const bot = !!th.turnStartedAt
      let state: WidgetState = th.state === 'pending_group' ? 'bot' : th.state as WidgetState
      if (!(await d.features.on(ch.orgId, 'customer_care'))) state = 'off'
      else if (state === 'bot' && tz && !inWorkHours({ from: ch.hoursFrom, to: ch.hoursTo }, tz, now)) state = 'off_hours'
      if (state !== prev.state) yield { id: emitCursor(), event: { type: 'thread.state', state } }
      if (staff !== prev.staff) yield { id: emitCursor(), event: { type: 'typing', who: 'staff', on: staff } }
      if (bot !== prev.bot) yield { id: emitCursor(), event: { type: 'typing', who: 'bot', on: bot } }
      prev = { state, staff, bot }

      if (!busy) await waiter.wait(nextWake)
    } finally { waiter.done() }
  }
}

// ---------- Ghi SSE ----------

/** Ghi SSE: ping mỗi 15 giây, đóng khi trình duyệt ngắt (theo mẫu `sseResponse` của apps/api). */
export function widgetSse(open: (signal: AbortSignal) => AsyncIterable<{ id: string; event: WidgetEvent }>, headers: Record<string, string> = {}): Response {
  const ac = new AbortController()
  const enc = new TextEncoder()
  let ping: ReturnType<typeof setInterval> | undefined
  const stop = () => { if (ac.signal.aborted) return; ac.abort(); clearInterval(ping) }
  const body = new ReadableStream<Uint8Array>({
    async start(ctrl) {
      ping = setInterval(() => { try { ctrl.enqueue(enc.encode(': ping\n\n')) } catch { stop() } }, 15_000)
      try {
        // Mở luồng ngay (trình duyệt biết đã nối), rồi mới tới sự kiện.
        ctrl.enqueue(enc.encode(': ok\n\n'))
        for await (const it of open(ac.signal)) ctrl.enqueue(enc.encode(encodeSse({ id: it.id || undefined, event: it.event.type, data: it.event })))
      } catch (e) { if (!ac.signal.aborted) console.error(`[widget sse] ${(e as Error).name}`) }
      stop()
      try { ctrl.close() } catch { /* đã đóng */ }
    },
    cancel() { stop() },
  })
  return new Response(body, { headers: { ...headers, 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive', 'x-accel-buffering': 'no' } })
}
