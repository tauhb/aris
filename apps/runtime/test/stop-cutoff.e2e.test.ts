// Dừng tới đúng lúc tin đang được chuẩn bị, ở supervisor hay trong bridge: lượt đã dừng không nhận gì nữa và không chạy lại.
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { eq } from 'drizzle-orm'
import { schema } from '@aris/db'
import { privateSession } from '../src/session-key.ts'
import { startGroupHarness } from './helpers/group-harness.ts'

let h: Awaited<ReturnType<typeof startGroupHarness>>
beforeAll(async () => { h = await startGroupHarness({ sweepMs: 3_600_000 }) }, 120_000)
afterAll(async () => { await h.close() })

type Hub = { send(scope: string, m: Record<string, unknown>): boolean }
type Inner = { o: { hub: Hub; cancelCards(session: string, why: string, o?: unknown): Promise<void> } }
const inner = () => h.rt.supervisor as unknown as Inner
const session = privateSession('b1')
const sent = (text: string) => h.mock.requests.filter((r) => JSON.stringify(r.body.messages).includes(text)).length
const script = (when: string, delayMs = 0) => h.mock.script({ when: (r) => r.lastRole === 'user' && !!r.lastUserText?.includes(when), delayMs, reply: { text: 'đã đọc' } })
const rowOf = async (id: string) => (await h.db.select().from(schema.run).where(eq(schema.run.id, id)))[0]!
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

test('tin chen còn đang chuẩn bị khi Dừng tới: lượt vẫn mang dấu Dừng, tin không xuống runner', async () => {
  script('việc đang làm', 4_000)
  const runId = await h.priv('b1', 'việc đang làm')
  await h.until(async () => (await h.statusOf(runId)) === 'running' && sent('việc đang làm') === 1)
  const o = inner().o, cancelCards = o.cancelCards, send = o.hub.send
  let release!: () => void, reached!: () => void
  const hold = new Promise<void>((r) => { release = r }), preparing = new Promise<void>((r) => { reached = r })
  const down: string[] = []
  o.cancelCards = async (s, why, x) => { if (why === 'new-message') { reached(); await hold } await cancelCards(s, why, x) }
  // Lệnh dừng chưa tới bridge: lượt còn `running` lúc tin chen chuẩn bị xong.
  o.hub.send = (s, m) => { down.push(String(m.type)); return m.type === 'session.cancel' ? true : send.call(o.hub, s, m) }
  try {
    const steering = h.rt.supervisor.promptFromApi({ botId: session, runId, text: 'ý chen muộn', mode: 'steer' })
    await preparing
    await h.rt.supervisor.cancel(session, { stop: true })
    release()
    await steering
    expect(down).not.toContain('session.prompt')
    expect((await rowOf(runId)).endReason).toBe('stopped')
  } finally { release(); o.cancelCards = cancelCards; o.hub.send = send }
  await h.rt.supervisor.cancel(session, { stop: true })
  await h.until(async () => (await h.statusOf(runId)) === 'cancelled')
  expect(sent('ý chen muộn')).toBe(0)
})

test('bridge nhận lệnh dừng khi còn đang chuẩn bị lời nhắn: không giao lời đó, lượt kết thúc là đã huỷ', async () => {
  script('mở phiên')
  await h.done(await h.priv('b1', 'mở phiên'))
  script('lời tới cùng lệnh dừng')
  await h.db.insert(schema.run).values({ id: 'sat', orgId: 'o1', spaceId: 's1', threadId: 'th-b1', botId: 'b1' })
  const hub = inner().o.hub
  // `renew` buộc bridge chờ mở phiên mới, lệnh dừng được xử lý trong lúc đó.
  hub.send('space:s1', { type: 'session.prompt', botId: session, runId: 'sat', mode: 'followup', text: 'lời tới cùng lệnh dừng', images: [], renew: { reason: 'idle', handoff: null } })
  hub.send('space:s1', { type: 'session.cancel', botId: session, stop: true })
  await h.until(async () => ['cancelled', 'completed', 'failed'].includes((await h.statusOf('sat')) ?? ''), 20_000)
  await wait(1_000)
  expect(await h.statusOf('sat')).toBe('cancelled')
  expect(h.mock.requests.filter((r) => r.lastRole === 'user' && !!r.lastUserText?.includes('lời tới cùng lệnh dừng'))).toHaveLength(0)
})

test('lượt cũ còn `queued` ở DB mà đã ở trong runner, tin mới tới trước lệnh Dừng: lượt cũ dừng hẳn, lượt mới chạy trọn', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'aris-cut-')), out = join(dir, 'out.txt')
  h.mock.script({ when: (r) => r.lastRole === 'user' && !!r.lastUserText?.includes('việc cũ còn queued'), delayMs: 4_000, reply: { toolCall: { name: 'shell', args: { command: `echo x >> ${out}` } } } })
  script('việc mới sau Dừng', 3_000)
  const projector = h.rt.projector as unknown as { writeRunning(runId: string, ...rest: unknown[]): Promise<void> }
  const write = projector.writeRunning
  let release!: () => void
  const hold = new Promise<void>((r) => { release = r })
  // Ghi "running" còn kẹt (DB chậm): lượt nằm `queued` dù runner đã nhận.
  projector.writeRunning = async (runId, ...rest) => { if (runId === 'cu') await hold; return write.call(projector, runId, ...rest) }
  const turns = (h.rt.supervisor as unknown as { turns: Map<string, { sent?: boolean }> }).turns
  const send = async (id: string, text: string) => {
    await h.db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: 'th-b1', botId: 'b1' })
    await h.rt.supervisor.prompt({ botId: session, runId: id, text, mode: 'followup' })
  }
  try {
    await send('cu', 'việc cũ còn queued')
    await h.until(() => sent('việc cũ còn queued') === 1)
    // Như API lúc bấm Dừng: lượt `queued` bị huỷ ngay ở DB; lệnh gọi runtime tới sau tin mới.
    await h.db.update(schema.run).set({ status: 'cancelled', endedAt: new Date() }).where(eq(schema.run.id, 'cu'))
    await send('moi', 'việc mới sau Dừng')
    release()
    await h.rt.supervisor.cancel(session, { stop: true, runIds: ['cu'] })
    await wait(1_000)
    // turn/end muộn của lượt cũ không đóng mục của lượt mới.
    expect(turns.get('moi')?.sent).toBe(true)
    await h.until(async () => ['cancelled', 'completed', 'failed'].includes((await h.statusOf('moi')) ?? ''), 20_000)
    expect(await h.statusOf('moi')).toBe('completed')
    await wait(3_000)
    expect(await h.statusOf('cu')).toBe('cancelled')
    expect(existsSync(out), 'lượt cũ còn chạy thao tác').toBe(false)
  } finally { release(); projector.writeRunning = write; rmSync(dir, { recursive: true, force: true }) }
})

test('bridge: lượt mới kèm `stopFirst` tới khi lượt cũ còn đang chuẩn bị: lời cũ không được giao', async () => {
  script('lời cũ đang chuẩn bị')
  script('lời mới kèm dừng')
  for (const id of ['cbi', 'kem']) await h.db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: 'th-b1', botId: 'b1' })
  const hub = inner().o.hub
  const prompt = (runId: string, text: string, o: Record<string, unknown>) => hub.send('space:s1', { type: 'session.prompt', botId: session, runId, mode: 'followup', text, images: [], ...o })
  // `renew` buộc bridge chờ mở phiên mới; lượt mới tới trong lúc đó.
  prompt('cbi', 'lời cũ đang chuẩn bị', { renew: { reason: 'idle', handoff: null } })
  prompt('kem', 'lời mới kèm dừng', { stopFirst: true })
  await h.until(async () => ['cancelled', 'completed', 'failed'].includes((await h.statusOf('kem')) ?? ''), 20_000)
  await wait(1_000)
  expect(h.mock.requests.filter((r) => r.lastRole === 'user' && !!r.lastUserText?.includes('lời cũ đang chuẩn bị'))).toHaveLength(0)
  expect(await h.statusOf('cbi')).toBe('cancelled')
  expect(await h.statusOf('kem')).toBe('completed')
})

test('lượt đỗ được duyệt giữa lúc runtime đang xử lý Dừng: không chạy sau Dừng', async () => {
  script('lời nối lại sau duyệt')
  await h.db.insert(schema.run).values({ id: 'do', orgId: 'o1', spaceId: 's1', threadId: 'th-b1', botId: 'b1', status: 'parked', parkReason: 'approval', parkedMs: 1_000 })
  const o = inner().o, cancelCards = o.cancelCards
  // Như người bấm duyệt đúng lúc này: parked → waiting → queued trước khi thẻ đỗ bị bỏ.
  o.cancelCards = async (s, why, x) => { await h.db.update(schema.run).set({ status: 'queued' }).where(eq(schema.run.id, 'do')); await cancelCards(s, why, x) }
  try { await h.rt.supervisor.cancel(session, { stop: true, runIds: ['do'] }) } finally { o.cancelCards = cancelCards }
  await h.rt.supervisor.prompt({ botId: session, runId: 'do', text: 'lời nối lại sau duyệt', mode: 'followup' })
  await wait(1_500)
  expect(sent('lời nối lại sau duyệt')).toBe(0)
  expect(await h.statusOf('do')).toBe('cancelled')
})

test.each([['followup'], ['steer']] as const)('lời bị bỏ vì Dừng (%s): lượt xếp hàng sau chạy ngay, không đợi kỳ quét', async (mode) => {
  const first = `dau-${mode}`, next = `sau-${mode}`, queued = `việc xếp sau ${mode}`
  script(`việc đầu ${mode}`, 3_000)
  script(queued)
  const o = inner().o, cancelCards = o.cancelCards
  let release!: () => void, reached!: () => void, armed = false
  const hold = new Promise<void>((r) => { release = r }), preparing = new Promise<void>((r) => { reached = r })
  o.cancelCards = async (s, why, x) => { if (why === 'new-message' && armed) { armed = false; reached(); await hold } await cancelCards(s, why, x) }
  const row = (id: string) => h.db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: 'th-b1', botId: 'b1' })
  try {
    await row(first)
    if (mode === 'steer') {
      await h.rt.supervisor.prompt({ botId: session, runId: first, text: `việc đầu ${mode}`, mode: 'followup' })
      await h.until(async () => (await h.statusOf(first)) === 'running')
    }
    armed = true
    const sending = h.rt.supervisor.prompt({ botId: session, runId: first, text: mode === 'steer' ? 'ý chen bị bỏ' : `việc đầu ${mode}`, mode })
    await preparing
    await row(next)
    await h.db.update(schema.run).set({ status: 'waiting' }).where(eq(schema.run.id, next))
    await h.rt.supervisor.prompt({ botId: session, runId: next, text: queued, mode: 'queue' }, { wait: false })
    await h.db.update(schema.run).set(mode === 'steer' ? { endReason: 'stopped' } : { status: 'cancelled' }).where(eq(schema.run.id, first))
    // Lượt đang chạy kết thúc trong lúc tin chen còn đang chuẩn bị.
    if (mode === 'steer') {
      await h.rt.supervisor.cancel(session, { stop: true, runIds: [first] })
      await h.until(async () => (await h.statusOf(first)) === 'cancelled')
      await wait(500)
    }
    release()
    await sending
    await h.until(async () => (await h.statusOf(next)) === 'completed', 10_000)
  } finally { release(); o.cancelCards = cancelCards }
})

test('lượt đỗ mang dấu Dừng mà lệnh huỷ không tới: khởi động lại thì đóng, không nằm chờ thẻ', async () => {
  await h.db.insert(schema.run).values({ id: 'ket', orgId: 'o1', spaceId: 's1', threadId: 'th-b1', botId: 'b1', status: 'parked', parkReason: 'approval', endReason: 'stopped' })
  const again = await h.restart({ sameDir: true })
  try {
    await again.started
    await h.until(async () => (await h.statusOf('ket')) === 'cancelled', 15_000)
  } finally { await again.close() }
})
