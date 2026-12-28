import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomBytes } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { serve } from '@hono/node-server'
import { eq } from 'drizzle-orm'
import { appendEvent, loadWidgetChannel, schema, setRating } from '@aris/db'
import type { WidgetEvent } from '@aris/contracts/widget'
import { startHarness } from './harness.ts'
import { connectWidget } from '../src/internal.ts'
import { publicApp } from '../src/server.ts'
import { enqueue, insertMessage } from '../src/store.ts'
import { DeltaGate } from '../src/widget/delta.ts'
import { WidgetHub } from '../src/widget/hub.ts'
import { cursorId, heldCursor, issueTicket, parseCursor, redeemTicket, threadTag, TicketBook } from '../src/widget/stream.ts'
import { StreamSlots } from '../src/widget/rate-limit.ts'
import { rotateWidgetKey } from '../src/internal.ts'
import { verifyToken } from '../src/widget/sign.ts'
import { visitorHash } from '../src/widget/visitor.ts'

describe('heldCursor', () => {
  const B1 = { at: '2026-11-11T04:00:01.000Z', id: 'b1' }, B2 = { at: '2026-11-11T04:00:02.000Z', id: 'b2' }, M3 = { at: '2026-11-11T04:00:03.000Z', id: 'm3' }
  it('giữ ở tin đang gửi sớm nhất CHƯA phát: B1 đã phát (gửi xong giữa lượt đọc), B2 còn gửi, M3 phát sau', () => {
    expect(heldCursor(M3, [B1, B2], new Set(['b1']))).toEqual({ at: B2.at, id: '' })
  })
  it('không tin chặn nào chưa phát: không giữ', () => {
    expect(heldCursor(M3, [B1, B2], new Set(['b1', 'b2']))).toEqual(M3)
    expect(heldCursor(M3, [], new Set())).toEqual(M3)
  })
  it('con trỏ còn trước tin chặn: không đổi', () => {
    expect(heldCursor(B1, [B2], new Set())).toEqual(B1)
    expect(heldCursor(null, [B2], new Set())).toBeNull()
  })
})

describe('con trỏ có nhãn thread hệ thống', () => {
  it('t: là 8 ký tự hex của băm, không lộ id thread; đọc lại được; nhãn hỏng thì bỏ', () => {
    const t = threadTag('t-abc')
    expect(t).toMatch(/^[0-9a-f]{8}$/)
    expect(t).not.toContain('abc')
    const c = { m: null, e: 7, t }
    expect(parseCursor(cursorId(c))).toEqual(c)
    expect(parseCursor('e:3|t:XYZ')).toEqual({ m: null, e: 3, t: null })
  })
})

describe('DeltaGate', () => {
  it('giữ 12 ký tự đầu, rồi phát phần mới', () => {
    const g = new DeltaGate()
    expect(g.push('r1', 'Dạ được')).toBeNull()
    expect(g.push('r1', ' ạ, máy có bơm')).toBe('Dạ được ạ, máy có bơm')
    expect(g.push('r1', ' tăng áp')).toBe(' tăng áp')
  })
  it('lượt [im lặng] không bao giờ phát', () => {
    const g = new DeltaGate()
    expect(g.push('r2', '[im lặng]')).toBeNull()
    expect(g.push('r2', ' thêm chữ')).toBeNull()
  })
  it('khoá theo tiền tố bị che trên phần tích luỹ (khoá cắt ngang hai mẩu)', () => {
    const g = new DeltaGate()
    const a = g.push('r3', 'Khoá của bạn là sk-ant-api03-AAAA') ?? ''
    const b = g.push('r3', 'BBBBCCCCDDDDEEEE xong') ?? ''
    expect(a + b).not.toMatch(/AAAABBBB/)
    expect(a + b).not.toMatch(/sk-ant/)
    expect(a + b).toBe('Khoá của bạn là [khoá bị che · 33 ký tự] xong')
  })
  it('đuôi có thể là đầu khoá thì giữ lại tới khi rõ', () => {
    const g = new DeltaGate()
    expect(g.push('r4', 'Mã của bạn là ghp_')).toBe('Mã của bạn là ')
    expect(g.push('r4', 'abc thôi ạ')).toBe('ghp_abc thôi ạ')
  })
  it('token im lặng có đệm khoảng trắng, dấu chấm, hoa thường cũng bị giữ', () => {
    const g = new DeltaGate()
    expect(g.push('r6', '[  im lặng  ]')).toBeNull()
    expect(g.push('r6', '. rồi chữ thêm')).toBeNull()
    const g2 = new DeltaGate()
    expect(g2.push('r7', '  [IM LẶNG].')).toBeNull()
    expect(g2.push('r7', ' và tiếp nữa')).toBeNull()
  })
  it('reset xoá trạng thái của lượt', () => {
    const g = new DeltaGate()
    expect(g.push('r5', '[im lặng] chờ chút')).toBeNull()
    g.reset('r5')
    expect(g.push('r5', 'Dạ chào anh chị ạ')).toBe('Dạ chào anh chị ạ')
  })
})

describe('StreamSlots', () => {
  it('mỗi khách tối đa 3: luồng thứ tư đóng luồng cũ nhất; IP đủ trần thì từ chối; nhả chỗ một lần', () => {
    const s = new StreamSlots(3, 5)
    const closed: number[] = []
    const rel = [0, 1, 2, 3].map((i) => s.acquire('k1', 'ip1', () => closed.push(i))!)
    expect(closed).toEqual([0])
    expect(s.contactCount('k1')).toBe(3)
    expect(s.ipCount('ip1')).toBe(4) // luồng 0 còn giữ chỗ IP tới khi thật sự kết thúc
    rel[0]!(); rel[0]!()
    expect(s.ipCount('ip1')).toBe(3)
    s.acquire('k2', 'ip1', () => {}); s.acquire('k3', 'ip1', () => {})
    expect(s.acquire('k4', 'ip1', () => {})).toBeNull()
    expect(s.acquire('k4', 'ip2', () => {})).not.toBeNull()
    rel[1]!()
    expect(s.acquire('k4', 'ip1', () => {})).not.toBeNull()
  })
})

describe('vé: viết lại hạn không dùng lại được', () => {
  it('hạn viết khác (số 0 đầu, dấu +, khoảng trắng, hex) bị từ chối; vé dùng rồi bị từ chối', () => {
    const now = 1_700_000_000_000, book = new TicketBook()
    const t = issueTicket('bi-mat', 'c1', 'ct1', now)
    const [ct, nonce, exp, sig] = t.split('.') as [string, string, string, string]
    for (const e of [`0${exp}`, `+${exp}`, ` ${exp}`, `0x${Number(exp).toString(16)}`, `${exp}.0`]) {
      expect(redeemTicket('bi-mat', 'c1', `${ct}.${nonce}.${e}.${sig}`, now, book)).toBeNull()
    }
    expect(verifyToken('bi-mat', `0${exp}.${sig}`, ['c1', 'ct1', nonce], now)).toBe(false)
    expect(redeemTicket('bi-mat', 'c1', t, now, book)).toBe('ct1')
    expect(redeemTicket('bi-mat', 'c1', t, now, book)).toBeNull()
  })
})

describe('TicketBook', () => {
  it('một lần, hết hạn thì quên', () => {
    const b = new TicketBook()
    expect(b.use('v1', 1_000, 500)).toBe(true)
    expect(b.use('v1', 1_000, 600)).toBe(false)
    expect(b.use('v2', 1_000, 600)).toBe(true)
    b.use('v3', 5_000, 2_000) // dọn v1, v2 đã hết hạn
    expect(b.size).toBe(1)
  })
})

type Got = { id: string | null; event: WidgetEvent }
/** Đọc SSE (id dạng chuỗi `m:…|e:…`, nên không dùng SseParser vốn ép id thành số). */
function sseReader(res: Response) {
  const got: Got[] = []
  const waiters: Array<() => void> = []
  let buf = ''
  const reader = res.body!.getReader()
  const dec = new TextDecoder()
  let ended = false
  const done = (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        buf += dec.decode(value, { stream: true })
        for (let i = buf.indexOf('\n\n'); i >= 0; i = buf.indexOf('\n\n')) {
          const block = buf.slice(0, i); buf = buf.slice(i + 2)
          let id: string | null = null, data = ''
          for (const line of block.split('\n')) {
            if (!line || line.startsWith(':')) continue
            const c = line.indexOf(':'), k = line.slice(0, c), v = line.slice(c + 1).replace(/^ /, '')
            if (k === 'id') id = v; else if (k === 'data') data += v
          }
          if (data) { got.push({ id, event: JSON.parse(data) as WidgetEvent }); waiters.splice(0).forEach((w) => w()) }
        }
      }
    } catch { /* đóng */ }
    ended = true
  })()
  return {
    got,
    /** Máy chủ đóng luồng trong `ms`: true. */
    async closedWithin(ms: number): Promise<boolean> {
      await Promise.race([done, new Promise((r) => setTimeout(r, ms))])
      return ended
    },
    async until(pred: (e: WidgetEvent) => boolean, ms = 8_000): Promise<Got> {
      const end = Date.now() + ms
      for (;;) {
        const hit = got.find((g) => pred(g.event))
        if (hit) return hit
        if (Date.now() > end) throw new Error(`chưa thấy sự kiện; đã có: ${JSON.stringify(got.map((g) => g.event))}`)
        await new Promise<void>((r) => { waiters.push(r); setTimeout(r, 200) })
      }
    },
    close: () => reader.cancel().catch(() => {}),
  }
}

let h: Awaited<ReturnType<typeof startHarness>>, key: string, url: string, stop: () => void, hub: WidgetHub
const tok = () => randomBytes(32).toString('base64url')
let ipN = 0
const hdr = (v?: string) => ({ origin: h.d.env.publicUrl, 'content-type': 'application/json', 'x-forwarded-for': `203.0.113.${++ipN % 250}`, ...(v ? { 'x-aris-visitor': v } : {}) })
const ticket = async (v: string) => {
  const r = await fetch(`${url}/w/${key}/stream-ticket`, { method: 'POST', headers: hdr(v), body: '{}' })
  expect(r.status).toBe(200)
  return (await r.json() as { ticket: string }).ticket
}
const streamReq = async (v: string, o: { after?: string; ip?: string } = {}) => {
  const t = await ticket(v)
  return fetch(`${url}/w/${key}/stream?ticket=${encodeURIComponent(t)}${o.after ? `&after=${encodeURIComponent(o.after)}` : ''}`, { headers: { origin: h.d.env.publicUrl, ...(o.ip ? { 'x-forwarded-for': o.ip } : {}) } })
}
const open = async (v: string, after?: string, ip?: string) => {
  const r = await streamReq(v, { after, ip })
  expect(r.status).toBe(200)
  expect(r.headers.get('content-type')).toMatch(/text\/event-stream/)
  return sseReader(r)
}
const chOf = async () => (await loadWidgetChannel(h.d.sys, key))!
async function session(v: string) {
  await fetch(`${url}/w/${key}/session`, { method: 'POST', headers: hdr(v), body: '{}' })
  return h.thread(visitorHash(v))
}
let tick = 0
const at = () => new Date(Date.UTC(2026, 10, 11, 4, 0, 0, ++tick * 10))
async function contactSays(threadId: string, text: string) {
  const ch = await chOf()
  return (await h.db.transaction((tx) => insertMessage(tx, h.master, { ch, threadId, direction: 'in', sender: 'contact', text, externalId: `e${++tick}`, at: at() })))!
}
/** Tin ra (bot/nhân viên) vào hàng đợi rồi đánh `sent` (như bộ nối web_widget). */
async function outSends(threadId: string, text: string, o: { sender?: 'bot' | 'staff'; draft?: boolean; sent?: boolean } = {}) {
  const ch = await chOf()
  const id = (await h.db.transaction(async (tx) => {
    const m = await insertMessage(tx, h.master, { ch, threadId, direction: 'out', sender: o.sender ?? 'bot', ...(o.sender === 'staff' ? { staffId: 'lan' } : {}), text, draft: o.draft ?? false, at: at() })
    if (!o.draft) await enqueue(tx, ch, m!, at())
    return m
  }))!
  if (!o.draft && o.sent !== false) await h.db.update(schema.channelOutbox).set({ state: 'sent' }).where(eq(schema.channelOutbox.messageId, id))
  return id
}
async function sysThread(chThreadId: string) {
  const id = `t-${randomBytes(4).toString('hex')}`
  await h.db.insert(schema.thread).values({ id, orgId: 'o1', spaceId: 's1', botId: 'b1', kind: 'channel' })
  await h.db.update(schema.channelThread).set({ arisThreadId: id }).where(eq(schema.channelThread.id, chThreadId))
  return id
}
const progress = (threadId: string, runId: string, delta: string) =>
  h.db.transaction((tx) => appendEvent(tx, h.master, { threadId, event: { type: 'thread.progress', runId, delta }, runId }))
const runEnd = (threadId: string, runId: string, type: 'run.completed' | 'run.failed' = 'run.completed') =>
  h.db.transaction((tx) => appendEvent(tx, h.master, { threadId, event: type === 'run.failed' ? { type, runId, error: 'hỏng' } : { type, runId }, runId }))

beforeAll(async () => {
  h = await startHarness()
  key = (await connectWidget(h.d, { orgId: 'o1', spaceId: 's1', ownerId: 'lan', botId: 'b1', name: 'Website', origins: ['https://an-phat.vn'] })).publicKey
  hub = await WidgetHub.start(h.ownerUrl)
  h.d.widgetHub = hub
  const s = serve({ fetch: publicApp(h.d).fetch, port: 0, hostname: '127.0.0.1' })
  await new Promise<void>((r) => s.once('listening', () => r()))
  url = `http://127.0.0.1:${(s.address() as AddressInfo).port}`
  stop = () => s.close()
})
afterAll(async () => { stop(); await hub.close(); await h.close() })

describe('SSE widget', () => {
  it('vé: một lần, 60 giây, đúng khách', async () => {
    const v = tok()
    await session(v)
    // Thiếu mã khách: không cấp vé.
    expect((await fetch(`${url}/w/${key}/stream-ticket`, { method: 'POST', headers: hdr(), body: '{}' })).status).toBe(401)
    const t = await ticket(v)
    expect(t).not.toContain(v)
    const go = (tk: string) => fetch(`${url}/w/${key}/stream?ticket=${encodeURIComponent(tk)}`)
    // Thiếu vé, vé sai chữ ký: 401.
    expect((await fetch(`${url}/w/${key}/stream`)).status).toBe(401)
    const forged = t.replace(/.$/, (c) => (c === 'A' ? 'B' : 'A'))
    expect((await go(forged)).status).toBe(401)
    // Đổi sang khách khác (cùng chữ ký): 401.
    const other = tok(); await session(other)
    const [ct] = await h.db.select().from(schema.channelContact).where(eq(schema.channelContact.externalId, visitorHash(other)))
    expect((await go(`${ct!.id}${t.slice(t.indexOf('.'))}`)).status).toBe(401)
    // Đúng: mở được một lần.
    const r1 = await go(t)
    expect(r1.status).toBe(200)
    await r1.body!.cancel()
    expect((await go(t)).status).toBe(401)
    // Hết 60 giây: 401.
    const t2 = await ticket(v)
    h.advance(61_000)
    expect((await go(t2)).status).toBe(401)
  })

  it('message.created của tin bot mang điểm của chính khách này, không mang điểm của người chấm khác', async () => {
    const v = tok(); const th = await session(v)
    const hash = visitorHash(v)
    await h.db.update(schema.channelThread).set({ botId: 'b1' }).where(eq(schema.channelThread.id, th.id))
    const s = await open(v)
    try {
      await s.until((e) => e.type === 'thread.state')
      const bot = await outSends(th.id, 'Dạ được ạ.', { sent: false })
      await setRating(h.d.sys, h.master, { target: { channelMessageId: bot }, rater: `visitor:${hash}`, value: -1, comment: 'sai', surface: 'widget' })
      await setRating(h.d.sys, h.master, { target: { channelMessageId: bot }, rater: 'visitor:nguoikhac', value: 1, surface: 'widget' })
      await h.db.update(schema.channelOutbox).set({ state: 'sent' }).where(eq(schema.channelOutbox.messageId, bot))
      const ev = (await s.until((e) => e.type === 'message.created' && e.id === bot)).event as Extract<WidgetEvent, { type: 'message.created' }>
      expect(ev.rating).toBe(-1)
      const plain = await outSends(th.id, 'Tin không ai chấm.')
      const ev2 = (await s.until((e) => e.type === 'message.created' && e.id === plain)).event as Extract<WidgetEvent, { type: 'message.created' }>
      expect(ev2.rating).toBeUndefined()
    } finally { s.close() }
  })
  it('tin bot gửi (outbox sent) tới khung; nháp thì không; tin nhân viên có tên', async () => {
    const v = tok(); const th = await session(v)
    const s = await open(v)
    try {
      await s.until((e) => e.type === 'thread.state')
      await outSends(th.id, 'NHÁP BOT', { draft: true })
      const queued = await outSends(th.id, 'CHƯA GỬI', { sender: 'staff', sent: false })
      const c = await contactSays(th.id, 'Máy lọc AP-900 giá bao nhiêu?')
      const bot = await outSends(th.id, 'Dạ, 5,9 triệu ạ.')
      const staff = await outSends(th.id, 'Em Lan đây ạ.', { sender: 'staff' })
      await s.until((e) => e.type === 'message.created' && e.id === staff)
      const msgs = s.got.filter((g) => g.event.type === 'message.created').map((g) => g.event as Extract<WidgetEvent, { type: 'message.created' }>)
      expect(msgs.map((m) => m.id)).toEqual([c, bot, staff])
      expect(msgs[1]).toMatchObject({ sender: 'bot', text: 'Dạ, 5,9 triệu ạ.' })
      expect(msgs[2]).toMatchObject({ sender: 'staff', staffName: 'Lan', text: 'Em Lan đây ạ.' })
      expect(JSON.stringify(s.got)).not.toMatch(/NHÁP BOT|CHƯA GỬI/)
      // Tin nhân viên còn trong hàng đợi giữ con trỏ lại ngay trước nó (nối lại thì phát bù khi nó gửi xong).
      const [q] = await h.db.select({ at: schema.channelMessage.createdAt }).from(schema.channelMessage).where(eq(schema.channelMessage.id, queued))
      expect(s.got.find((g) => g.event.type === 'message.created' && g.event.id === staff)!.id).toBe(`m:${q!.at.toISOString()}:|e:0`)
    } finally { s.close() }
  })

  it('delta từ thread.progress của lượt khách; message.replaced khi tin chính thức tới', async () => {
    const v = tok(); const th = await session(v)
    const sys = await sysThread(th.id)
    const s = await open(v)
    try {
      await s.until((e) => e.type === 'thread.state')
      await contactSays(th.id, 'Lắp chung cư được không?')
      await progress(sys, 'run-1', 'Dạ được')
      await progress(sys, 'run-1', ' ạ, máy có bơm')
      const d1 = await s.until((e) => e.type === 'message.delta')
      expect(d1.event).toEqual({ type: 'message.delta', turnId: 'run-1', text: 'Dạ được ạ, máy có bơm' })
      expect(d1.id).toMatch(/e:\d+/)
      await progress(sys, 'run-1', ' tăng áp')
      await s.until((e) => e.type === 'message.delta' && e.text === ' tăng áp')
      await runEnd(sys, 'run-1')
      const bot = await outSends(th.id, 'Dạ được ạ, máy có bơm tăng áp.')
      const rep = await s.until((e) => e.type === 'message.replaced')
      expect(rep.event).toEqual({ type: 'message.replaced', turnId: 'run-1', id: bot })
      // Lượt lỗi: khung xoá bản đang chạy.
      await progress(sys, 'run-2', 'Dạ em kiểm tra giúp ạ')
      await s.until((e) => e.type === 'message.delta' && e.turnId === 'run-2')
      await runEnd(sys, 'run-2', 'run.failed')
      expect((await s.until((e) => e.type === 'message.replaced' && e.turnId === 'run-2')).event).toEqual({ type: 'message.replaced', turnId: 'run-2', id: null })
    } finally { s.close() }
  })

  it('thread hệ thống sinh SAU khi luồng đã mở (lượt khách đầu tiên): delta vẫn tới ngay, không đợi tin chính thức', async () => {
    const v = tok(); const th = await session(v)
    const s = await open(v)
    try {
      await s.until((e) => e.type === 'thread.state')
      await contactSays(th.id, 'Showroom mở cửa mấy giờ?')
      // Như apps/channels/turns.ts: khoá lượt (bot đang soạn) rồi runtime mới tạo thread hệ thống (ensureGuestThread).
      await h.db.update(schema.channelThread).set({ turnStartedAt: new Date() }).where(eq(schema.channelThread.id, th.id))
      await s.until((e) => e.type === 'typing' && e.who === 'bot' && e.on)
      const sys = await sysThread(th.id)
      await progress(sys, 'run-late', 'Dạ showroom mở cửa')
      // Không có tin nào khác đánh thức luồng: delta phải tới nhờ báo của chính thread hệ thống (chờ thường 25 giây).
      const d = (await s.until((e) => e.type === 'message.delta', 3_000)).event as Extract<WidgetEvent, { type: 'message.delta' }>
      expect(d.turnId).toBe('run-late')
      expect(d.text).toMatch(/^Dạ showroom mở/)
    } finally { s.close() }
  })

  it('hai tin ra đang gửi: B1 gửi xong, B2 còn gửi, tin khách sau đó không đẩy con trỏ qua B2; nối lại nhận B2 khi gửi xong', async () => {
    const v = tok(); const th = await session(v)
    const s1 = await open(v)
    const b1 = await outSends(th.id, 'B1', { sender: 'staff', sent: false })
    const b2 = await outSends(th.id, 'B2', { sender: 'staff', sent: false })
    await h.db.update(schema.channelOutbox).set({ state: 'sent' }).where(eq(schema.channelOutbox.messageId, b1))
    await s1.until((e) => e.type === 'message.created' && e.id === b1)
    const m3 = await contactSays(th.id, 'M3')
    const ev = await s1.until((e) => e.type === 'message.created' && e.id === m3)
    const [r2] = await h.db.select({ at: schema.channelMessage.createdAt }).from(schema.channelMessage).where(eq(schema.channelMessage.id, b2))
    expect(ev.id!.split('|')[0]).toBe(`m:${r2!.at.toISOString()}:`)
    s1.close()
    await h.db.update(schema.channelOutbox).set({ state: 'sent' }).where(eq(schema.channelOutbox.messageId, b2))
    const s2 = await open(v, ev.id!)
    try {
      await s2.until((e) => e.type === 'message.created' && e.id === b2)
    } finally { s2.close() }
  })

  it('đổi thread hệ thống (đổi bot): seq sự kiện tính lại từ đầu thread mới, không bỏ sót delta', async () => {
    const v = tok(); const th = await session(v)
    const old = await sysThread(th.id)
    for (let i = 0; i < 5; i++) await progress(old, 'run-cu', `cũ ${i} `)
    await runEnd(old, 'run-cu')
    const s = await open(v)
    try {
      await s.until((e) => e.type === 'thread.state')
      const fresh = await sysThread(th.id)
      await progress(fresh, 'run-moi', 'Dạ em là bot mới, em chào chị ạ')
      const d = (await s.until((e) => e.type === 'message.delta' && e.turnId === 'run-moi', 3_000))
      expect(d.id).toContain(`t:${threadTag(fresh)}`)
      // Nối lại bằng con trỏ của thread cũ: không đọc nhầm seq của thread cũ trên thread mới (coi như chưa có con trỏ sự kiện).
      const s2 = await open(v, `e:6|t:${threadTag(old)}`)
      try {
        await s2.until((e) => e.type === 'thread.state')
        await progress(fresh, 'run-moi', ' chị cần tư vấn mẫu bàn nào ạ')
        await s2.until((e) => e.type === 'message.delta' && e.turnId === 'run-moi')
        expect(s2.got.filter((g) => g.event.type === 'message.delta').map((g) => (g.event as { text: string }).text).join('')).not.toContain('Dạ em là bot mới')
      } finally { s2.close() }
    } finally { s.close() }
  })

  it('con trỏ cũ không nhãn (e:N) khi chưa có thread hệ thống: thread sinh sau đó vẫn phát từ sự kiện đầu', async () => {
    const v = tok(); const th = await session(v)
    const s = await open(v, 'e:3')
    try {
      await s.until((e) => e.type === 'thread.state')
      const sys = await sysThread(th.id)
      await progress(sys, 'run-dau', 'Dạ em chào chị, em giúp gì được ạ')
      const d = (await s.until((e) => e.type === 'message.delta' && e.turnId === 'run-dau', 3_000)).event as Extract<WidgetEvent, { type: 'message.delta' }>
      expect(d.text).toMatch(/^Dạ em chào chị/)
    } finally { s.close() }
  })

  it('kênh bật duyệt trước khi gửi: không có delta', async () => {
    const ch = await chOf()
    await h.db.update(schema.channel).set({ approveBeforeSend: true }).where(eq(schema.channel.id, ch.id))
    const v = tok(); const th = await session(v)
    const sys = await sysThread(th.id)
    const s = await open(v)
    try {
      await s.until((e) => e.type === 'thread.state')
      await progress(sys, 'run-a', 'Dạ được ạ, máy có bơm tăng áp')
      const bot = await outSends(th.id, 'Dạ được ạ.')
      await s.until((e) => e.type === 'message.created' && e.id === bot)
      expect(s.got.some((g) => g.event.type === 'message.delta' || g.event.type === 'message.replaced')).toBe(false)
    } finally {
      s.close()
      await h.db.update(schema.channel).set({ approveBeforeSend: false }).where(eq(schema.channel.id, ch.id))
    }
  })

  it('nối lại với after: phát bù đúng thứ tự, không trùng', async () => {
    const v = tok(); const th = await session(v)
    const sys = await sysThread(th.id)
    const s1 = await open(v)
    const a = await contactSays(th.id, 'Tin một')
    const b = await outSends(th.id, 'Tin hai')
    await progress(sys, 'run-x', 'Dạ em chào chị ạ')
    await s1.until((e) => e.type === 'message.delta')
    await s1.until((e) => e.type === 'message.created' && e.id === b)
    const cursor = [...s1.got].reverse().find((g) => g.id)!.id!
    expect(cursor).toMatch(new RegExp(`^m:[^|]+:${b}\\|e:1\\|t:${threadTag(sys)}$`))
    s1.close()
    // Trong lúc rớt mạng:
    const c = await outSends(th.id, 'Tin ba')
    const dd = await contactSays(th.id, 'Tin bốn')
    await progress(sys, 'run-x', ' Chị cần gì ạ')
    const s2 = await open(v, cursor)
    try {
      await s2.until((e) => e.type === 'message.created' && e.id === dd)
      await s2.until((e) => e.type === 'message.delta')
      const ids = s2.got.filter((g) => g.event.type === 'message.created').map((g) => (g.event as { id: string }).id)
      expect(ids).toEqual([c, dd])
      expect(ids).not.toContain(a)
      const deltas = s2.got.filter((g) => g.event.type === 'message.delta').map((g) => (g.event as { text: string }).text)
      expect(deltas.join('')).toBe(' Chị cần gì ạ')
    } finally { s2.close() }
  })

  it('tin ra gửi muộn (sau tin khách mới hơn) vẫn tới khung, một lần', async () => {
    const v = tok(); const th = await session(v)
    const s = await open(v)
    try {
      await s.until((e) => e.type === 'thread.state')
      const slow = await outSends(th.id, 'Tin gửi chậm', { sent: false })
      const c = await contactSays(th.id, 'Alo?')
      await s.until((e) => e.type === 'message.created' && e.id === c)
      await h.db.update(schema.channelOutbox).set({ state: 'sent' }).where(eq(schema.channelOutbox.messageId, slow))
      await s.until((e) => e.type === 'message.created' && e.id === slow)
      await contactSays(th.id, 'Cảm ơn')
      await s.until((e) => e.type === 'message.created' && e.text === 'Cảm ơn')
      expect(s.got.filter((g) => g.event.type === 'message.created' && g.event.id === slow)).toHaveLength(1)
    } finally { s.close() }
  })

  it('nối lại với con trỏ giữ ở tin đang gửi (m:<mốc>:|e:N): nhận tin đó khi gửi xong và tin tới lúc rớt mạng', async () => {
    const v = tok(); const th = await session(v)
    const s1 = await open(v)
    const queued = await outSends(th.id, 'Đang gửi', { sent: false })
    const c1 = await contactSays(th.id, 'Alo')
    const got = await s1.until((e) => e.type === 'message.created' && e.id === c1)
    s1.close()
    const [q] = await h.db.select({ at: schema.channelMessage.createdAt }).from(schema.channelMessage).where(eq(schema.channelMessage.id, queued))
    expect(got.id).toBe(`m:${q!.at.toISOString()}:|e:0`)
    const c2 = await contactSays(th.id, 'Có ai không?')
    await h.db.update(schema.channelOutbox).set({ state: 'sent' }).where(eq(schema.channelOutbox.messageId, queued))
    const s2 = await open(v, got.id!)
    try {
      await s2.until((e) => e.type === 'message.created' && e.id === c2)
      const ids = s2.got.filter((g) => g.event.type === 'message.created').map((g) => (g.event as { id: string }).id)
      expect(ids).toContain(queued)
      expect(ids.indexOf(queued)).toBeLessThan(ids.indexOf(c2))
    } finally { s2.close() }
  })

  it('tin bot tới khi không còn lượt mở: message.replaced cho lượt cuối gate thấy', async () => {
    const v = tok(); const th = await session(v)
    const sys = await sysThread(th.id)
    const s = await open(v)
    try {
      await s.until((e) => e.type === 'thread.state')
      await progress(sys, 'run-q', 'Dạ')
      await runEnd(sys, 'run-q', 'run.failed') // lượt chưa phát gì: không mở
      await new Promise((r) => setTimeout(r, 200))
      const bot = await outSends(th.id, 'Dạ, em đây.')
      expect((await s.until((e) => e.type === 'message.replaced')).event).toEqual({ type: 'message.replaced', turnId: 'run-q', id: bot })
    } finally { s.close() }
  })

  it('staff_typing_until đặt → typing staff on; trạng thái needs_human → thread.state', async () => {
    const v = tok(); const th = await session(v)
    const s = await open(v)
    try {
      expect((await s.until((e) => e.type === 'thread.state')).event).toEqual({ type: 'thread.state', state: 'bot' })
      await h.db.update(schema.channelThread).set({ staffTypingUntil: new Date(Date.now() + 60_000) }).where(eq(schema.channelThread.id, th.id))
      await s.until((e) => e.type === 'typing' && e.who === 'staff' && e.on)
      await h.db.update(schema.channelThread).set({ turnStartedAt: new Date() }).where(eq(schema.channelThread.id, th.id))
      await s.until((e) => e.type === 'typing' && e.who === 'bot' && e.on)
      await h.db.update(schema.channelThread).set({ turnStartedAt: null, state: 'needs_human' }).where(eq(schema.channelThread.id, th.id))
      await s.until((e) => e.type === 'thread.state' && e.state === 'needs_human')
      await s.until((e) => e.type === 'typing' && e.who === 'bot' && !e.on)
    } finally { s.close() }
  })
  it('mỗi khách tối đa 3 luồng: mở luồng thứ tư thì luồng cũ nhất bị đóng, các luồng khác vẫn mở', async () => {
    const v = tok(); await session(v)
    const ss = [await open(v), await open(v), await open(v)]
    try {
      for (const s of ss) await s.until((e) => e.type === 'thread.state')
      const s4 = await open(v); ss.push(s4)
      expect(await ss[0]!.closedWithin(3_000)).toBe(true)
      // Luồng bị chen chỗ nhận sự kiện kết thúc làm sự kiện cuối: khung dừng hẳn, không nối lại.
      expect(ss[0]!.got.at(-1)?.event).toEqual({ type: 'stream.closed', reason: 'displaced' })
      expect(ss[1]!.got.some((g) => g.event.type === 'stream.closed')).toBe(false)
      expect(await ss[1]!.closedWithin(300)).toBe(false)
      expect(await s4.closedWithin(300)).toBe(false)
    } finally { ss.forEach((s) => s.close()) }
  })

  it('mỗi IP tối đa 20 luồng mở cùng lúc: luồng thứ 21 bị 429; đóng một luồng thì mở lại được', async () => {
    const ip = '198.51.100.77'
    const ss: Array<ReturnType<typeof sseReader>> = []
    try {
      for (let i = 0; i < 7; i++) {
        const v = tok(); await session(v)
        for (let j = 0; j < 3 && ss.length < 20; j++) ss.push(await open(v, undefined, ip))
      }
      expect(ss).toHaveLength(20)
      const v = tok(); await session(v)
      const r = await streamReq(v, { ip })
      expect(r.status).toBe(429)
      ss.shift()!.close()
      await new Promise((r) => setTimeout(r, 300))
      const again = await streamReq(v, { ip })
      expect(again.status).toBe(200)
      await again.body!.cancel()
    } finally { ss.forEach((s) => s.close()) }
  })

  it('đổi khoá: luồng mở bằng khoá cũ bị đóng', async () => {
    const saved = key
    const ch = await connectWidget(h.d, { orgId: 'o1', spaceId: 's1', ownerId: 'lan', botId: 'b1', name: 'Đổi khoá', origins: ['https://an-phat.vn'] })
    key = ch.publicKey
    try {
      const v = tok(); const th = await session(v)
      const s = await open(v)
      try {
        await s.until((e) => e.type === 'thread.state')
        await rotateWidgetKey(h.d, { channelId: ch.channelId, actorId: 'lan' })
        expect(await s.closedWithin(300)).toBe(false) // chưa có gì đánh thức vòng
        // Đánh thức vòng (trigger báo khi thread đổi): vòng kiểm lại khoá.
        await h.db.update(schema.channelThread).set({ staffTypingUntil: new Date(Date.now() + 60_000) }).where(eq(schema.channelThread.id, th.id))
        expect(await s.closedWithin(5_000)).toBe(true)
        expect(s.got.at(-1)?.event).toEqual({ type: 'stream.closed', reason: 'key_rotated' })
      } finally { s.close() }
    } finally { key = saved }
  })

  it('kênh ngắt: luồng nhận stream.closed channel_off rồi đóng', async () => {
    const saved = key
    const ch = await connectWidget(h.d, { orgId: 'o1', spaceId: 's1', ownerId: 'lan', botId: 'b1', name: 'Ngắt kênh', origins: ['https://an-phat.vn'] })
    key = ch.publicKey
    try {
      const v = tok(); const th = await session(v)
      const s = await open(v)
      try {
        await s.until((e) => e.type === 'thread.state')
        await h.db.update(schema.channel).set({ status: 'disconnected' }).where(eq(schema.channel.id, ch.channelId))
        await h.db.update(schema.channelThread).set({ staffTypingUntil: new Date(Date.now() + 60_000) }).where(eq(schema.channelThread.id, th.id))
        expect(await s.closedWithin(5_000)).toBe(true)
        expect(s.got.at(-1)?.event).toEqual({ type: 'stream.closed', reason: 'channel_off' })
      } finally { s.close() }
    } finally { key = saved }
  })
})
