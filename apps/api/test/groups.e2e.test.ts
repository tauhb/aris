import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { and, eq } from 'drizzle-orm'
import type { ProductEventT } from '@aris/contracts'
import { appendMessage, personOfTurn, schema } from '@aris/db'
import { startMockGateway, type MockGateway, type RecordedRequest } from '@aris/testkit'
import { rpcClient, startTestApi, type TestApi } from './helpers.ts'

type Rpc = ReturnType<typeof rpcClient>
let api: TestApi, mock: MockGateway, a: Rpc, other: Rpc, bao: Rpc, outsider: Rpc
let spaceId: string, credId: string, b1: string, b2: string, b3: string, otherSpaceBot: string, cliBot: string, groupId: string
const b2Name = 'Binh'

const until = <T>(f: () => Promise<T>, ok: (v: T) => boolean, timeout = 60_000) =>
  vi.waitFor(async () => expect(ok(await f())).toBe(true), { timeout, interval: 50 })
const textIncludes = (s: string) => (r: RecordedRequest) => r.lastRole === 'user' && r.lastUserText.includes(s)
const carrying = (s: string) => mock.requests.filter((r) => JSON.stringify(r.body.messages).includes(s))
const statusOf = async (id: string) => (await api.deps.systemDb.select({ status: schema.run.status }).from(schema.run).where(eq(schema.run.id, id)))[0]?.status
const routeOf = async (messageId: string) => (await api.deps.systemDb.select().from(schema.groupRoute).where(eq(schema.groupRoute.messageId, messageId)))[0]
const idle = (id = groupId) => until(() => a.groups.history({ id }), (h) => h.active.length === 0)

/** Sự kiện của thread nhóm từ afterSeq tới khi gặp sự kiện cần chờ. */
async function collect(id: string, afterSeq: number, stop: (e: ProductEventT) => boolean, ms = 30_000) {
  const seen: ProductEventT[] = []
  const ac = new AbortController(); const timer = setTimeout(() => ac.abort(), ms)
  try {
    for await (const it of await a.groups.subscribe({ id, afterSeq }, { signal: ac.signal })) { seen.push(it.event); if (stop(it.event)) break }
  } finally { clearTimeout(timer) }
  return seen
}

/** Thay lời gọi route nội bộ của runtime trong lúc test; `over` trả undefined thì gọi runtime thật. Trả hàm trả lại như cũ. */
function patchInternal(over: (path: string, body: unknown) => Promise<unknown> | undefined) {
  const rt = api.deps.runtime
  const orig = rt.internal.bind(rt)
  rt.internal = (async (path: string, body: unknown) => (await over(path, body)) ?? orig(path, body)) as typeof rt.internal
  return { orig, restore: () => { rt.internal = orig } }
}

/** Giữ lại lời gọi groups/wake: lượt nằm ở `waiting` như runtime chưa nhận được. Trả hàm thả các lời gọi đã giữ. */
function holdWakes(o: { failChanged?: boolean } = {}) {
  const held: unknown[] = []
  const p = patchInternal(async (path, body) => {
    if (path === 'groups/wake') { held.push(body); return { accepted: true } }
    if (path === 'groups/changed' && o.failChanged) throw new Error('runtime không trả lời')
    return undefined
  })
  return async () => { p.restore(); for (const b of held) await p.orig('groups/wake', b) }
}

async function mkBot(rpc: Rpc, space: string, name: string) {
  const id = (await rpc.bots.create({ spaceId: space, name })).id
  await a.bots.update({ id, patch: { modelProvider: credId, modelId: 'mock-a', instructions: `CHI-DAN-${name}` } })
  return id
}

beforeAll(async () => {
  mock = await startMockGateway({ chunkDelayMs: 10 })
  api = await startTestApi({ runtime: 'real' })
  a = rpcClient(api, await api.signUp('a@anphat.vn', 'Minh Anh'))
  other = rpcClient(api, await api.signUp('x@khac.vn', 'Người Khác'))
  await a.members.invite({ email: 'bao@anphat.vn', role: 'member' })
  bao = rpcClient(api, await api.signUp('bao@anphat.vn', 'Phạm Quốc Bảo'))
  await a.members.invite({ email: 'chi@anphat.vn', role: 'member' })
  outsider = rpcClient(api, await api.signUp('chi@anphat.vn', 'Chi Ngoài Space'))
  credId = (await a.models.connect({ label: 'Mock', baseUrl: mock.url, apiKey: 'sk-that', models: ['mock-a'] })).id
  spaceId = (await a.spaces.create({ name: 'Nhóm việc' })).id
  const [{ orgId }] = await api.deps.systemDb.select({ orgId: schema.space.orgId }).from(schema.space).where(eq(schema.space.id, spaceId))
  await api.deps.systemDb.insert(schema.spaceMember).values({ spaceId, userId: (await bao.me.get()).user.id, orgId, role: 'member' })
  b1 = await mkBot(a, spaceId, 'An')
  b2 = await mkBot(a, spaceId, b2Name)
  b3 = await mkBot(a, spaceId, 'Cuong')
  otherSpaceBot = (await a.bots.list({})).find((b) => b.spaceId !== spaceId)!.id
  cliBot = await mkBot(a, spaceId, 'May')
  await api.deps.systemDb.update(schema.bot).set({ engine: 'agent' }).where(eq(schema.bot.id, cliBot))
}, 120_000)
afterAll(async () => { await api?.close(); await mock?.close() })

test('tạo nhóm: 2–10 bot, không nhận bot khác space, không nhận bot CLI', async () => {
  const g = await a.groups.create({ spaceId, name: 'Đội', botIds: [b1, b2] })
  groupId = g.id
  expect(g.mainBotId).toBe(b1)
  expect(g.members.map((m) => [m.botId, m.name, m.usable])).toEqual([[b1, 'An', true], [b2, b2Name, true]])
  await expect(a.groups.create({ spaceId, name: 'x', botIds: [b1, otherSpaceBot] })).rejects.toThrow('cùng space')
  await expect(a.groups.create({ spaceId, name: 'x', botIds: [b1, cliBot] })).rejects.toThrow('CLI')
  await expect(a.groups.create({ spaceId, name: 'x', botIds: [b1] })).rejects.toThrow()
  expect((await a.groups.list({ spaceId })).map((x) => x.id)).toEqual([groupId])
})

test('chỉ chủ bot hoặc quản trị space được đưa bot vào nhóm', async () => {
  await expect(bao.groups.create({ spaceId, name: 'Của Bảo', botIds: [b1, b2] })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  // Thành viên space vẫn xem được nhóm.
  expect((await bao.groups.get({ id: groupId })).name).toBe('Đội')
})

test('người ngoài tổ chức không thấy nhóm', async () => {
  await expect(other.groups.get({ id: groupId })).rejects.toThrow()
  await expect(other.groups.history({ id: groupId })).rejects.toThrow()
  await expect(other.groups.send({ id: groupId, text: 'xâm nhập', clientNonce: 'x' })).rejects.toThrow()
  expect(await other.groups.list({ spaceId })).toEqual([])
})

test('người cùng tổ chức nhưng không thuộc space không thấy nhóm', async () => {
  expect(await outsider.groups.list({ spaceId })).toEqual([])
  await expect(outsider.groups.get({ id: groupId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(outsider.groups.history({ id: groupId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect((async () => { for await (const _ of await outsider.groups.subscribe({ id: groupId, afterSeq: 0 })) break })()).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('gửi không nhắc ai: bot chính chạy, tin và trả lời vào thread nhóm, không có gì ở thread riêng', async () => {
  const r = await a.groups.send({ id: groupId, text: 'chào nhóm', clientNonce: 'n1' })
  expect(r.wakes).toEqual([{ botId: b1, runId: expect.any(String), mode: 'new' }])
  await until(() => a.groups.history({ id: groupId }), (h) => h.active.length === 0 && h.messages.some((m) => m.role === 'bot'))
  const h = await a.groups.history({ id: groupId })
  const botMsg = h.messages.find((m) => m.role === 'bot')!
  expect(h.runBots[botMsg.runId!]).toBe(b1)
  expect((await a.threads.history({ botId: b1 })).messages.some((m) => JSON.stringify(m).includes('chào nhóm'))).toBe(false)
  // Lượt mới ghi người nhắn (started_by): kết nối theo người của lượt nhóm chọn đúng người này.
  const [run] = await api.deps.systemDb.select({ startedBy: schema.run.startedBy }).from(schema.run).where(eq(schema.run.id, r.wakes[0]!.runId))
  expect(run?.startedBy).toBe((await a.me.get()).user.id)
})

test('gửi trùng clientNonce không tạo lượt mới', async () => {
  const r = await a.groups.send({ id: groupId, text: 'chào nhóm', clientNonce: 'n1' })
  expect(r.wakes).toEqual([])
})

test('@everyone và @Tên, người gửi tiếp khi bot đang chạy thì lái, đang chờ thì không tạo lượt', async () => {
  mock.script({ when: textIncludes('@everyone họp'), delayMs: 3000, reply: { text: 'ĐÃ-HỌP' } })
  const all = await a.groups.send({ id: groupId, text: '@everyone họp', clientNonce: 'n2' })
  expect(all.wakes.map((w) => w.botId).sort()).toEqual([b1, b2].sort())
  await until(() => a.groups.history({ id: groupId }), (h) => h.active.some((x) => x.botId === b2))
  const next = await a.groups.send({ id: groupId, text: `@${b2Name} thêm`, clientNonce: 'n3' })
  expect(next.wakes).toHaveLength(1)
  expect(next.wakes[0]).toMatchObject({ botId: b2, runId: all.wakes.find((w) => w.botId === b2)!.runId })
  expect(['steer', 'none']).toContain(next.wakes[0]!.mode)
  await idle()
  // Tin lái chỉ tới phiên của Binh.
  expect(carrying(`@${b2Name} thêm`).some((q) => JSON.stringify(q.body).includes('CHI-DAN-Binh'))).toBe(true)
  expect(carrying(`@${b2Name} thêm`).filter((q) => JSON.stringify(q.body).includes('CHI-DAN-An'))).toEqual([])
})

test('Trả lời tin của bot đánh thức đúng bot đó', async () => {
  const h = await a.groups.history({ id: groupId })
  const of2 = h.messages.find((m) => m.role === 'bot' && h.runBots[m.runId!] === b2)!
  const r = await a.groups.send({ id: groupId, text: 'ý này thì sao', clientNonce: 'n4', replyToId: of2.id })
  expect(r.wakes.map((w) => w.botId)).toEqual([b2])
  await idle()
})

test('bot chính không có model thì bot kế tiếp trả lời và có một dòng', async () => {
  const sys = api.deps.systemDb
  await sys.update(schema.bot).set({ modelProvider: null, modelId: null }).where(eq(schema.bot.id, b1))
  try {
    expect((await a.groups.get({ id: groupId })).members.find((m) => m.botId === b1)?.usable).toBe(false)
    // Bảo gửi: a vừa nói với Binh nên tin của a sẽ theo lượt nói, không qua bot chính.
    const r = await bao.groups.send({ id: groupId, text: 'có ai không', clientNonce: 'n5' })
    expect(r.wakes.map((w) => w.botId)).toEqual([b2])
    const h = await a.groups.history({ id: groupId })
    expect(JSON.stringify(h.messages)).toContain('trả lời thay')
    await idle()
  } finally {
    await sys.update(schema.bot).set({ modelProvider: credId, modelId: 'mock-a' }).where(eq(schema.bot.id, b1))
  }
})

test('Dừng theo bot và Dừng cả nhóm', async () => {
  mock.script({ when: textIncludes('việc dài'), delayMs: 20_000, reply: { text: 'KHÔNG-ĐƯỢC-THẤY' } })
  await a.groups.send({ id: groupId, text: '@everyone việc dài', clientNonce: 'n6' })
  await until(() => a.groups.history({ id: groupId }), (h) => h.active.length === 2)
  expect(await a.groups.stop({ id: groupId, botId: b1 })).toEqual({ stopped: true })
  await until(() => a.groups.history({ id: groupId }), (h) => h.active.length === 1 && h.active[0]!.botId === b2)
  expect(await a.groups.stop({ id: groupId })).toEqual({ stopped: true })
  await idle()
  expect(JSON.stringify((await a.groups.history({ id: groupId })).messages)).not.toContain('KHÔNG-ĐƯỢC-THẤY')
})

test('Dừng huỷ cả lượt đang chờ chưa tới runtime: lượt thành cancelled, có run.cancelled, bot không trả lời vào nhóm', async () => {
  const release = holdWakes()
  let runId: string
  try {
    const { eventSeq } = await a.groups.history({ id: groupId })
    const r = await a.groups.send({ id: groupId, text: 'đợi đã nhé', clientNonce: 'n-cho' })
    expect(r.wakes).toEqual([{ botId: b1, runId: expect.any(String), mode: 'new' }])
    runId = r.wakes[0]!.runId
    expect(await statusOf(runId)).toBe('waiting')
    expect(await a.groups.stop({ id: groupId })).toEqual({ stopped: true })
    expect(await statusOf(runId)).toBe('cancelled')
    const seen = await collect(groupId, eventSeq, (e) => e.type === 'run.cancelled' && e.runId === runId)
    expect(seen.at(-1)).toEqual({ type: 'run.cancelled', runId })
  } finally {
    // Lời đánh thức tới muộn sau Dừng: runtime thấy lượt đã huỷ và không gửi cho model.
    await release()
  }
  await new Promise((ok) => setTimeout(ok, 2000))
  expect(await statusOf(runId)).toBe('cancelled')
  expect(carrying('đợi đã nhé')).toEqual([])
  const h = await a.groups.history({ id: groupId })
  expect(h.messages.some((m) => m.role === 'bot' && m.runId === runId)).toBe(false)
})

test('runtime không nhận lời đánh thức: lượt mới thành failed kèm run.failed, tin sau mở được lượt mới', async () => {
  let calls = 0
  const p = patchInternal(async (path) => {
    if (path === 'groups/wake') { calls++; throw new Error('runtime không trả lời') }
    return undefined
  })
  let runId: string
  try {
    const { eventSeq } = await a.groups.history({ id: groupId })
    const r = await a.groups.send({ id: groupId, text: 'đánh thức hỏng', clientNonce: 'n-hong' })
    runId = r.wakes[0]!.runId
    expect(r.wakes).toEqual([{ botId: b1, runId, mode: 'new' }])
    expect(calls).toBe(1)
    expect(await statusOf(runId)).toBe('failed')
    const seen = await collect(groupId, eventSeq, (e) => e.type === 'run.failed' && e.runId === runId)
    expect(seen.at(-1)).toEqual({ type: 'run.failed', runId, error: 'Không đánh thức được bot, hãy gửi lại' })
  } finally { p.restore() }
  const again = await a.groups.send({ id: groupId, text: 'gửi lại nè', clientNonce: 'n-lai' })
  expect(again.wakes).toEqual([{ botId: b1, runId: expect.any(String), mode: 'new' }])
  expect(again.wakes[0]!.runId).not.toBe(runId)
  await until(() => statusOf(again.wakes[0]!.runId), (s) => s === 'completed')
  await idle()
})

test('Dừng theo bot chỉ huỷ lượt đang chờ của bot đó', async () => {
  const release = holdWakes()
  try {
    const r = await a.groups.send({ id: groupId, text: '@everyone chờ cả hai', clientNonce: 'n-cho-2' })
    const run1 = r.wakes.find((w) => w.botId === b1)!.runId, run2 = r.wakes.find((w) => w.botId === b2)!.runId
    expect(await a.groups.stop({ id: groupId, botId: b2 })).toEqual({ stopped: true })
    expect([await statusOf(run1), await statusOf(run2)]).toEqual(['waiting', 'cancelled'])
    await a.groups.stop({ id: groupId })
    expect(await statusOf(run1)).toBe('cancelled')
  } finally { await release() }
  // Không còn gì để dừng.
  expect(await a.groups.stop({ id: groupId })).toEqual({ stopped: false })
})

test('Dừng theo bot: bot không ở trong nhóm thì báo không thấy, không gọi runtime', async () => {
  let calls = 0
  const p = patchInternal(async (path) => { if (path === 'groups/stop') calls++; return undefined })
  try {
    await expect(a.groups.stop({ id: groupId, botId: b3 })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(a.groups.stop({ id: groupId, botId: otherSpaceBot })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    expect(calls).toBe(0)
  } finally { p.restore() }
})

test('lái khi lượt của bot còn queued: tin lái vào đúng lượt đó, không mở lượt mới', async () => {
  // Space mới: runner của space phải khởi động nên lượt đầu nằm ở queued đủ lâu để lái.
  const sp = (await a.spaces.create({ name: 'Space lái' })).id
  const c1 = await mkBot(a, sp, 'Chi'), c2 = await mkBot(a, sp, 'Dung')
  const g = await a.groups.create({ spaceId: sp, name: 'Lái', botIds: [c1, c2] })
  const first = await a.groups.send({ id: g.id, text: 'mở đầu', clientNonce: 'q1' })
  const runId = first.wakes[0]!.runId
  await vi.waitFor(async () => expect(['queued', 'running']).toContain(await statusOf(runId)), { timeout: 30_000, interval: 5 })
  expect(await statusOf(runId)).toBe('queued')
  const next = await a.groups.send({ id: g.id, text: 'lái khi chờ', clientNonce: 'q2' })
  expect(next.wakes).toEqual([{ botId: c1, runId, mode: 'steer' }])
  await until(() => statusOf(runId), (s) => s === 'completed')
  await idle(g.id)
  // Tin lái tới phiên của Chi, câu trả lời mang nó thuộc đúng lượt đầu, và không có lượt nào khác trong thread.
  expect(carrying('lái khi chờ').length).toBeGreaterThan(0)
  expect(carrying('lái khi chờ').every((q) => JSON.stringify(q.body).includes('CHI-DAN-Chi'))).toBe(true)
  const h = await a.groups.history({ id: g.id })
  const replies = h.messages.filter((m) => m.role === 'bot')
  expect(replies.length).toBeGreaterThan(0)
  expect(replies.every((m) => m.runId === runId)).toBe(true)
  const runs = await api.deps.systemDb.select({ id: schema.run.id }).from(schema.run).where(eq(schema.run.threadId, g.threadId))
  expect(runs.map((x) => x.id)).toEqual([runId])
})

test('sửa nhóm: đổi tên, bot chính, thêm và bớt bot; bot rời thì lượt chờ của nó bị huỷ', async () => {
  const g = await a.groups.create({ spaceId, name: 'Tạm', botIds: [b1, b2] })
  const added = await a.groups.update({ id: g.id, addBotIds: [b3], name: 'Đội hai', mainBotId: b3 })
  expect(added).toMatchObject({ name: 'Đội hai', mainBotId: b3 })
  expect(added.members.map((m) => m.botId)).toEqual([b1, b2, b3])
  await expect(a.groups.update({ id: g.id, addBotIds: [cliBot] })).rejects.toThrow('CLI')
  await expect(bao.groups.update({ id: g.id, addBotIds: [b3] })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  // Gỡ bot cũng là quyền trên bot đó; đổi tên thì thành viên space làm được.
  await expect(bao.groups.update({ id: g.id, removeBotIds: [b2] })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect((await bao.groups.update({ id: g.id, name: 'Đội hai' })).members.map((m) => m.botId)).toEqual([b1, b2, b3])
  // runtime không nhận cả lời đánh thức lẫn lời báo đổi nhóm: lượt chờ của bot bị gỡ vẫn phải huỷ ngay.
  const release = holdWakes({ failChanged: true })
  let runId: string
  try {
    runId = (await a.groups.send({ id: g.id, text: 'việc của Cuong', clientNonce: 'u1' })).wakes[0]!.runId
    const h0 = await a.groups.history({ id: g.id })
    const removed = await a.groups.update({ id: g.id, removeBotIds: [b3] })
    expect(removed.members.map((m) => m.botId)).toEqual([b1, b2])
    expect(removed.mainBotId).toBe(b1)
    expect(await statusOf(runId)).toBe('cancelled')
    const seen = await collect(g.id, h0.eventSeq, (e) => e.type === 'run.cancelled' && e.runId === runId)
    expect(seen.at(-1)).toEqual({ type: 'run.cancelled', runId })
  } finally { await release() }
  await new Promise((ok) => setTimeout(ok, 1000))
  expect(carrying('việc của Cuong')).toEqual([])
})

test('chưa đọc đếm tin bot và tin của người khác, không đếm tin của mình; markRead đưa về 0, người khác vẫn thấy số của họ', async () => {
  const g = await a.groups.create({ spaceId, name: 'Đọc', botIds: [b1, b2] })
  mock.script({ when: textIncludes('báo số'), reply: { text: 'Số liệu đây.' } })
  await a.groups.send({ id: g.id, text: 'báo số', clientNonce: crypto.randomUUID() })
  await until(() => a.groups.history({ id: g.id }), (h) => h.active.length === 0 && h.messages.some((m) => m.role === 'bot'))
  const mine = (await a.groups.list({ spaceId })).find((x) => x.id === g.id)!
  expect(mine.unread).toBe(1)
  expect(mine.last).toMatchObject({ role: 'bot', text: 'Số liệu đây.', botId: b1, authorId: null, authorName: null })
  const h = await a.groups.history({ id: g.id })
  await a.groups.markRead({ id: g.id, seq: h.messages.at(-1)!.seq })
  expect((await a.groups.list({ spaceId })).find((x) => x.id === g.id)!.unread).toBe(0)
  // Với Bảo, tin của người gửi cũng là tin mới: tin người đó cộng câu trả lời của bot.
  expect((await bao.groups.list({ spaceId })).find((x) => x.id === g.id)!.unread).toBe(2)
})

test('thả cảm xúc trong nhóm có sự kiện message.reactions', async () => {
  const g = await a.groups.create({ spaceId, name: 'Cảm xúc', botIds: [b1, b2] })
  const release = holdWakes()
  const sent = await a.groups.send({ id: g.id, text: 'xin chào', clientNonce: crypto.randomUUID() })
  const after = (await a.groups.history({ id: g.id })).eventSeq
  const r = await a.groups.react({ id: g.id, messageId: sent.messageId, emoji: '👍', on: true })
  expect(r.reactions).toEqual([{ emoji: '👍', userIds: [expect.any(String)] }])
  const ev = await collect(g.id, after, (e) => e.type === 'message.reactions')
  expect(ev.at(-1)).toMatchObject({ type: 'message.reactions', messageId: sent.messageId })
  await expect(a.groups.react({ id: groupId, messageId: sent.messageId, emoji: '👍', on: true })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await a.groups.stop({ id: g.id })
  await release()
})

test('tin của người có authorId, history có tên người', async () => {
  const g = await a.groups.create({ spaceId, name: 'Tác giả', botIds: [b1, b2] })
  const release = holdWakes()
  await a.groups.send({ id: g.id, text: 'tin của tôi', clientNonce: crypto.randomUUID() })
  const h = await a.groups.history({ id: g.id })
  const m = h.messages.find((x) => x.role === 'user')!
  expect(m.authorId).toBeTruthy()
  expect(h.people[m.authorId!]).toBe('Minh Anh')
  expect((await a.groups.get({ id: g.id })).last).toMatchObject({ role: 'user', text: 'tin của tôi', authorId: m.authorId, authorName: 'Minh Anh', botId: null })
  expect((await bao.groups.get({ id: g.id })).last).toMatchObject({ authorId: m.authorId, authorName: 'Minh Anh' })
  await a.groups.stop({ id: g.id })
  await release()
})

test('lưu trữ nhóm: chỉ người tạo hoặc quản trị, huỷ lượt chờ, nhóm biến khỏi danh sách', async () => {
  const g = await a.groups.create({ spaceId, name: 'Lưu trữ', botIds: [b1, b2] })
  expect(g.canManage).toBe(true)
  expect((await bao.groups.get({ id: g.id })).canManage).toBe(false)
  const release = holdWakes()
  const changed: unknown[] = []
  const spy = patchInternal(async (path, body) => { if (path === 'groups/changed') changed.push(body); return undefined })
  await a.groups.send({ id: g.id, text: 'việc chờ', clientNonce: crypto.randomUUID() })
  await expect(bao.groups.archive({ id: g.id })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await a.groups.archive({ id: g.id })
  spy.restore()
  await release()
  expect(changed).toEqual([{ threadId: g.threadId, removed: expect.arrayContaining([b1, b2]), archived: true }])
  expect((await a.groups.list({ spaceId })).some((x) => x.id === g.id)).toBe(false)
  await expect(a.groups.history({ id: g.id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  const runs = await api.deps.systemDb.select({ status: schema.run.status }).from(schema.run).where(eq(schema.run.threadId, g.threadId))
  expect(runs.length).toBeGreaterThan(0)
  expect(runs.every((r) => r.status === 'cancelled')).toBe(true)
})

test('quản trị space không phải người tạo vẫn lưu trữ được nhóm', async () => {
  const g = await a.groups.create({ spaceId, name: 'Của Bảo tạo', botIds: [b1, b2] })
  // Bảo không đưa được bot vào nhóm nên đặt người tạo thẳng trong DB: a còn là chủ space nhưng không còn là người tạo.
  const baoId = (await bao.me.get()).user.id
  await api.deps.systemDb.update(schema.botGroup).set({ createdBy: baoId }).where(eq(schema.botGroup.id, g.id))
  expect((await a.groups.get({ id: g.id })).canManage).toBe(true)
  expect((await a.groups.list({ spaceId })).find((x) => x.id === g.id)!.canManage).toBe(true)
  expect((await bao.groups.get({ id: g.id })).canManage).toBe(true)
  expect(await a.groups.archive({ id: g.id })).toEqual({ ok: true })
  expect((await a.groups.list({ spaceId })).some((x) => x.id === g.id)).toBe(false)
  const [row] = await api.deps.systemDb.select({ archivedAt: schema.botGroup.archivedAt }).from(schema.botGroup).where(eq(schema.botGroup.id, g.id))
  expect(row?.archivedAt).toBeInstanceOf(Date)
})

test('running liệt kê bot đang có lượt', async () => {
  const g = await a.groups.create({ spaceId, name: 'Đang chạy', botIds: [b1, b2] })
  mock.script({ when: textIncludes('việc lâu'), delayMs: 3000, reply: { text: 'XONG-VIỆC-LÂU' } })
  await a.groups.send({ id: g.id, text: `@${b2Name} việc lâu`, clientNonce: crypto.randomUUID() })
  await until(() => a.groups.get({ id: g.id }), (x) => x.running.includes(b2))
  await idle(g.id)
  expect((await a.groups.get({ id: g.id })).running).toEqual([])
})

test('bot nhận handoff_to_bot đang chạy: bots.list ghi assignedBy là bot chuyển', async () => {
  const g = await a.groups.create({ spaceId, name: 'Chuyển lượt', botIds: [b1, b2] })
  mock.script({ when: textIncludes('NHẬN-CHUYỂN-LƯỢT'), delayMs: 3000, reply: { text: 'BINH-ĐÃ-NHẬN' } })
  // Lời chuyển cho Binh kèm cả tin người gửi trong nhóm: luật của An phải loại tin của Binh ra.
  mock.script({ when: (r) => textIncludes('chuyển cho bạn kia')(r) && !r.lastUserText.includes('NHẬN-CHUYỂN-LƯỢT'), reply: { toolCall: { name: 'handoff_to_bot', args: { to: b2Name, text: 'NHẬN-CHUYỂN-LƯỢT' } } } })
  await a.groups.send({ id: g.id, text: 'chuyển cho bạn kia', clientNonce: crypto.randomUUID() })
  await until(() => a.bots.list({ spaceId }), (bs) => bs.find((b) => b.id === b2)?.assignedBy === 'An')
  await until(() => a.groups.history({ id: g.id, limit: 200 }), (h) => h.active.length === 0 && JSON.stringify(h.messages).includes('BINH-ĐÃ-NHẬN'))
})

test('lưu trữ bot dừng phiên nhóm và lượt của bot trong nhóm', async () => {
  const r = await a.groups.send({ id: groupId, text: `@${b2Name} việc dài nữa`, clientNonce: 'n7' })
  const runId = r.wakes[0]!.runId
  await until(() => a.groups.history({ id: groupId }), (h) => h.active.length === 1)
  await a.bots.archive({ id: b2 })
  // Rule trễ 20 giây: chờ ít hơn để lượt tự xong không thành âm tính giả.
  await until(() => a.groups.history({ id: groupId }), (h) => h.active.length === 0, 10_000)
  expect(['cancelled', 'failed']).toContain(await statusOf(runId))
  expect(JSON.stringify((await a.groups.history({ id: groupId })).messages)).not.toContain('KHÔNG-ĐƯỢC-THẤY')
  expect((await a.groups.get({ id: groupId })).members.find((m) => m.botId === b2)?.usable).toBe(false)
})

test('groups.list nhiều nhóm: mỗi nhóm giống groups.get; chưa đọc, tin cuối, tên người gửi, đang chạy, thứ tự thành viên đúng từng nhóm', async () => {
  const g1 = await a.groups.create({ spaceId, name: 'Lô 1', botIds: [b1, b3] })
  const g2 = await a.groups.create({ spaceId, name: 'Lô 2', botIds: [b3, b1] })
  const g3 = await a.groups.create({ spaceId, name: 'Lô 3', botIds: [b1, b3] })
  const sys = api.deps.systemDb, master = api.deps.env.masterKey
  const [{ orgId }] = await sys.select({ orgId: schema.space.orgId }).from(schema.space).where(eq(schema.space.id, spaceId))
  const meId = (await a.me.get()).user.id, baoId = (await bao.me.get()).user.id
  const put = (threadId: string, m: Omit<Parameters<typeof appendMessage>[2], 'threadId'>) => sys.transaction((tx) => appendMessage(tx, master, { threadId, ...m }))
  // Nhóm 1: tin của mình, thẻ chuyển model (không tính chưa đọc), dòng hệ thống, tin của Cuong trong lượt đang chạy.
  const r1 = crypto.randomUUID()
  await sys.insert(schema.run).values({ id: r1, orgId, spaceId, threadId: g1.threadId, botId: b3, status: 'running', trigger: 'user' })
  await put(g1.threadId, { role: 'user', authorId: meId, blocks: [{ type: 'text', text: 'việc lô 1' }] })
  await put(g1.threadId, { role: 'system', blocks: [{ type: 'card', card: { kind: 'model_switch', from: 'a', to: 'b' } }] })
  await put(g1.threadId, { role: 'system', blocks: [{ type: 'text', text: 'Minh Anh đã thêm Cuong' }] })
  await put(g1.threadId, { role: 'bot', runId: r1, blocks: [{ type: 'text', text: 'Cuong trả lời lô 1' }] })
  // Nhóm 2: tin cuối là của Bảo. Nhóm 3: chưa có tin.
  await put(g2.threadId, { role: 'user', authorId: baoId, blocks: [{ type: 'text', text: 'Bảo hỏi lô 2' }] })
  try {
    const ids = [g1.id, g2.id, g3.id]
    for (const [who, unread] of [[a, [2, 1, 0]], [bao, [3, 0, 0]]] as const) {
      const list = (await who.groups.list({ spaceId })).filter((x) => ids.includes(x.id))
      expect(list).toEqual(await Promise.all(ids.map((id) => who.groups.get({ id }))))
      expect(list.map((x) => x.unread)).toEqual(unread)
      expect(list.map((x) => x.members.map((m) => [m.botId, m.usable]))).toEqual([[[b1, true], [b3, true]], [[b3, true], [b1, true]], [[b1, true], [b3, true]]])
      expect(list.map((x) => x.running)).toEqual([[b3], [], []])
      expect(list[0]!.last).toMatchObject({ role: 'bot', text: 'Cuong trả lời lô 1', botId: b3, authorId: null, authorName: null })
      expect(list[1]!.last).toMatchObject({ role: 'user', text: 'Bảo hỏi lô 2', botId: null, authorId: baoId, authorName: 'Phạm Quốc Bảo' })
      expect(list[2]!.last).toBeNull()
      expect(list.map((x) => x.canManage)).toEqual(who === a ? [true, true, true] : [false, false, false])
    }
  } finally {
    await sys.update(schema.run).set({ status: 'completed', endedAt: new Date() }).where(eq(schema.run.id, r1))
  }
})

test('groups.markRead không đặt mốc đã đọc vượt tin cuối của nhóm', async () => {
  const g = await a.groups.create({ spaceId, name: 'Mốc đọc', botIds: [b1, b3] })
  const sys = api.deps.systemDb, master = api.deps.env.masterKey
  const r = crypto.randomUUID()
  const [{ orgId }] = await sys.select({ orgId: schema.space.orgId }).from(schema.space).where(eq(schema.space.id, spaceId))
  await sys.insert(schema.run).values({ id: r, orgId, spaceId, threadId: g.threadId, botId: b1, status: 'completed', trigger: 'user' })
  const put = (text: string) => sys.transaction((tx) => appendMessage(tx, master, { threadId: g.threadId, role: 'bot', runId: r, blocks: [{ type: 'text', text }] }))
  const first = await put('tin một')
  await a.groups.markRead({ id: g.id, seq: first.seq + 1000 })
  const [st] = await sys.select({ seq: schema.groupUserState.lastReadSeq }).from(schema.groupUserState).where(eq(schema.groupUserState.groupId, g.id))
  expect(st?.seq).toBe(first.seq)
  // Tin tới sau vẫn là chưa đọc.
  await put('tin hai')
  expect((await a.groups.get({ id: g.id })).unread).toBe(1)
})

test('subscribe nhận sự kiện của thread nhóm', async () => {
  const it = await a.groups.subscribe({ id: groupId, afterSeq: 0 })
  const first = await it.next()
  expect(first.done).toBe(false)
  expect((first.value as { seq: number }).seq).toBeGreaterThan(0)
  await it.return?.()
  const h = await a.groups.history({ id: groupId })
  const rows = await api.deps.systemDb.select({ id: schema.thread.id }).from(schema.thread).where(and(eq(schema.thread.id, h.threadId), eq(schema.thread.kind, 'group')))
  expect(rows).toHaveLength(1)
})

// b2 đã lưu trữ ở test trước: nhóm mới dùng b1, b3.
test('khôi phục nhóm: người tạo hoặc quản trị, nhóm về danh sách', async () => {
  const g = await a.groups.create({ spaceId, name: 'Khôi phục', botIds: [b1, b3] })
  await a.groups.archive({ id: g.id })
  const listed = (await a.groups.listArchived({ spaceId })).find((x) => x.id === g.id)!
  expect(listed).toMatchObject({ name: 'Khôi phục', canManage: true })
  expect(listed.members.map((m) => m.botId)).toEqual([b1, b3])
  expect((await bao.groups.listArchived({ spaceId })).find((x) => x.id === g.id)!.canManage).toBe(false)
  expect(await outsider.groups.listArchived({ spaceId }).catch(() => [])).toEqual([])
  await expect(bao.groups.restore({ id: g.id })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  const back = await a.groups.restore({ id: g.id })
  expect(back.id).toBe(g.id)
  expect((await a.groups.list({ spaceId })).some((x) => x.id === g.id)).toBe(true)
  expect((await a.groups.listArchived({ spaceId })).some((x) => x.id === g.id)).toBe(false)
  await expect(a.groups.restore({ id: g.id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('bot lưu trữ vẫn tính; dưới 2 bot chưa bị xoá thì không khôi phục được', async () => {
  const x = (await a.bots.create({ spaceId, name: 'Tạm X' })).id, y = (await a.bots.create({ spaceId, name: 'Tạm Y' })).id
  const g = await a.groups.create({ spaceId, name: 'Ít bot', botIds: [x, y] })
  await a.groups.archive({ id: g.id })
  await a.bots.archive({ id: y })
  expect((await a.groups.listArchived({ spaceId })).find((z) => z.id === g.id)!.members.find((m) => m.botId === y)?.archived).toBe(true)
  await a.bots.remove({ id: x, memory: 'delete' })
  expect((await a.groups.listArchived({ spaceId })).find((z) => z.id === g.id)!.members.map((m) => m.botId)).toEqual([y])
  await expect(a.groups.restore({ id: g.id })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Nhóm cần ít nhất 2 bot chưa bị xoá.' })
  const [row] = await api.deps.systemDb.select({ archivedAt: schema.botGroup.archivedAt }).from(schema.botGroup).where(eq(schema.botGroup.id, g.id))
  expect(row?.archivedAt).toBeInstanceOf(Date)
})

test('history ghi bot đã xoá hẳn của các lượt trong trang', async () => {
  const x = await mkBot(a, spaceId, 'Sẽ xoá')
  const g = await a.groups.create({ spaceId, name: 'Còn tin', botIds: [x, b1, b3] })
  mock.script({ when: textIncludes('báo cáo'), reply: { text: 'Đây.' } })
  await a.groups.send({ id: g.id, text: '@Sẽ xoá báo cáo', clientNonce: crypto.randomUUID() })
  await idle(g.id)
  expect((await a.groups.history({ id: g.id })).deletedBots).toEqual([])
  await a.bots.remove({ id: x, memory: 'delete' })
  const h = await a.groups.history({ id: g.id })
  expect(h.messages.some((m) => m.role === 'bot' && h.runBots[m.runId!] === x)).toBe(true)
  expect(h.deletedBots).toEqual([x])
})

test('người khác gọi đích danh khi lượt đang chạy (steer): others_joined bật, may_pass và quiet tắt, personOfTurn null', async () => {
  const g = await a.groups.create({ spaceId, name: 'Chen khi chạy', botIds: [b1, b3] })
  mock.script({ when: textIncludes('A việc dài'), delayMs: 4000, reply: { text: 'XONG-DÀI' } })
  const first = await a.groups.send({ id: g.id, text: 'A việc dài', clientNonce: 'st1' })
  const runId = first.wakes[0]!.runId
  await until(() => statusOf(runId), (s) => s === 'running')
  await api.deps.systemDb.update(schema.run).set({ quiet: true }).where(eq(schema.run.id, runId))
  const flags = async () => (await api.deps.systemDb.select({ othersJoined: schema.run.othersJoined, mayPass: schema.run.mayPass, quiet: schema.run.quiet }).from(schema.run).where(eq(schema.run.id, runId)))[0]
  expect(await flags()).toEqual({ othersJoined: false, mayPass: true, quiet: true })
  const next = await bao.groups.send({ id: g.id, text: '@An B chen khi chạy', clientNonce: 'st2' })
  expect(next.wakes[0]).toMatchObject({ runId, mode: 'steer' })
  expect(await flags()).toEqual({ othersJoined: true, mayPass: false, quiet: false })
  expect(await personOfTurn(api.deps.systemDb, { session: `${b1}~${g.threadId}`, runId })).toBeNull()
  await idle(g.id)
})

test('người khác nhắn lúc lượt đang chờ: có lượt riêng, others_joined không bật; chính người khởi động nhắn tiếp thì dùng chung lượt', async () => {
  const g = await a.groups.create({ spaceId, name: 'Lời người khác', botIds: [b1, b3] })
  const person = (runId: string) => personOfTurn(api.deps.systemDb, { session: `${b1}~${g.threadId}`, runId })
  const joined = async (runId: string) => (await api.deps.systemDb.select({ v: schema.run.othersJoined }).from(schema.run).where(eq(schema.run.id, runId)))[0]?.v
  const release = holdWakes()
  try {
    const first = await a.groups.send({ id: g.id, text: 'A mở lượt', clientNonce: 'oj1' })
    const runId = first.wakes[0]!.runId
    const me = (await a.me.get()).user.id
    expect(await person(runId)).toBe(me)
    // Chính người khởi động nhắn tiếp: cờ không bật.
    await a.groups.send({ id: g.id, text: 'A nhắn thêm', clientNonce: 'oj2' })
    expect(await joined(runId)).toBe(false)
    expect(await person(runId)).toBe(me)
    // Người khác nhắn lúc lượt còn waiting: họ có lượt riêng, lượt kia còn nguyên quyền dùng thứ riêng của người khởi động.
    const next = await bao.groups.send({ id: g.id, text: 'B chen vào', clientNonce: 'oj3' })
    expect(next.wakes[0]).toMatchObject({ botId: b1, mode: 'new' })
    expect(next.wakes[0]!.runId).not.toBe(runId)
    expect(await joined(runId)).toBe(false)
    expect(await person(runId)).toBe(me)
  } finally { await release() }
  await idle(g.id)
})

test('GĐ 2: người nói với người thì không bot nào chạy, có một dòng log', async () => {
  const g = await a.groups.create({ spaceId, name: 'Người với người', botIds: [b1, b3] })
  const r = await a.groups.send({ id: g.id, text: '@Phạm Quốc Bảo xem giúp mình', clientNonce: 'p1' })
  expect(r.wakes).toEqual([])
  expect(r.route).toMatchObject({ status: 'decided', reason: 'person_addressed', botIds: [] })
  const back = await bao.groups.send({ id: g.id, text: 'mình xem rồi', clientNonce: 'p2', replyToId: r.messageId })
  expect(back.wakes).toEqual([])
  // Gửi trùng: không quyết định lại, trả đúng quyết định cũ.
  expect((await a.groups.send({ id: g.id, text: '@Phạm Quốc Bảo xem giúp mình', clientNonce: 'p1' })).route).toEqual(r.route)
  const rows = await api.deps.systemDb.select().from(schema.groupRoute).where(eq(schema.groupRoute.threadId, g.threadId))
  expect(rows.map((x) => [x.stage, x.reason])).toEqual([['rule', 'person_addressed'], ['rule', 'person_addressed']])
  expect(await api.deps.systemDb.select().from(schema.run).where(eq(schema.run.threadId, g.threadId))).toEqual([])
})

test('GĐ 2: tin của người khác không vào lượt đang chờ thẻ', async () => {
  const g = await a.groups.create({ spaceId, name: 'Giữ thẻ', botIds: [b1, b3] })
  const release = holdWakes()
  try {
    const first = await a.groups.send({ id: g.id, text: '@An xoá tệp cũ', clientNonce: 'k1' })
    const runId = first.wakes[0]!.runId
    const sys = api.deps.systemDb
    await sys.update(schema.run).set({ status: 'running' }).where(eq(schema.run.id, runId))
    await sys.transaction((tx) => appendMessage(tx, api.deps.env.masterKey, { threadId: g.threadId, role: 'bot', runId, blocks: [{ type: 'card', card: { kind: 'tool-approval', id: 'k', state: 'waiting' } }] }))
    // Không @ và @ đích danh đều mở lượt riêng của Bảo. Huỷ lượt đó sau mỗi tin để tin sau xét đúng với lượt đang chờ thẻ.
    for (const [text, clientNonce] of [['báo giá xong chưa nhỉ', 'k2'], ['@An xem báo giá', 'k3']] as const) {
      const w = (await bao.groups.send({ id: g.id, text, clientNonce })).wakes[0]!
      expect(w).toMatchObject({ botId: b1, mode: 'new' })
      expect(w.runId).not.toBe(runId)
      await sys.update(schema.run).set({ status: 'cancelled' }).where(eq(schema.run.id, w.runId))
    }
    const [run] = await sys.select().from(schema.run).where(eq(schema.run.id, runId))
    expect(run!.othersJoined).toBe(false)
    const [card] = await sys.select().from(schema.waitingCard).where(eq(schema.waitingCard.runId, runId))
    expect(card!.closedAt).toBeNull()
  } finally { await a.groups.stop({ id: g.id }); await release() }
})

test('GĐ 2: người khác gọi bot đang chờ thẻ thì nhóm thấy một câu báo phải chờ', async () => {
  const g = await a.groups.create({ spaceId, name: 'Báo chờ', botIds: [b1, b3] })
  const held: unknown[] = []
  const p = patchInternal(async (path, body) => (path === 'groups/wake' ? (held.push(body), { accepted: true }) : undefined))
  const notes = async () => (await a.groups.history({ id: g.id })).messages.filter((m) => m.role === 'system').map((m) => m.blocks)
  try {
    const runId = (await a.groups.send({ id: g.id, text: '@An xoá tệp cũ', clientNonce: 'w1' })).wakes[0]!.runId
    const sys = api.deps.systemDb
    await sys.update(schema.run).set({ status: 'running' }).where(eq(schema.run.id, runId))
    await sys.transaction((tx) => appendMessage(tx, api.deps.env.masterKey, { threadId: g.threadId, role: 'bot', runId, blocks: [{ type: 'card', card: { kind: 'tool-approval', id: 'k', state: 'waiting', tool: 'delete_file', title: 'Xoá luong.xlsx' } }] }))
    const first = await bao.groups.send({ id: g.id, text: '@An xem báo giá', clientNonce: 'w2' })
    expect(first.wakes).toEqual([{ botId: b1, runId: expect.any(String), mode: 'new' }])
    const expected = [[{ type: 'text', text: 'An đang chờ duyệt hoặc trả lời một việc khác, xong sẽ trả lời bạn.' }]]
    expect(await notes()).toEqual(expected)
    const again = await bao.groups.send({ id: g.id, text: '@An gấp nhé', clientNonce: 'w3' })
    expect(again.wakes[0]).toMatchObject({ mode: 'none' })
    expect(await notes()).toEqual(expected)
    expect(JSON.stringify(held)).not.toContain('waitsCard')
    const [card] = await sys.select().from(schema.waitingCard).where(eq(schema.waitingCard.runId, runId))
    expect(card!.closedAt).toBeNull()
  } finally { await a.groups.stop({ id: g.id }); p.restore() }
})

test('GĐ 2: bot có thẻ hỏi mở thì "được" là câu trả lời, vào lượt chứ không im lặng', async () => {
  const g = await a.groups.create({ spaceId, name: 'Thẻ hỏi', botIds: [b1, b3] })
  const p = patchInternal(async (path) => (path === 'groups/wake' ? { accepted: true } : undefined))
  try {
    const runId = (await a.groups.send({ id: g.id, text: '@An gửi báo giá', clientNonce: 'q1' })).wakes[0]!.runId
    const sys = api.deps.systemDb
    await sys.update(schema.run).set({ status: 'running' }).where(eq(schema.run.id, runId))
    await sys.transaction((tx) => appendMessage(tx, api.deps.env.masterKey, { threadId: g.threadId, role: 'bot', runId, blocks: [{ type: 'card', card: { kind: 'ask', id: 'q', state: 'waiting', question: 'Gửi cho ai', options: [] } }] }))
    // Cảm ơn không đánh thức ai (kẻo thẻ bị bỏ), tin sau vẫn tới được bot.
    for (const [text, clientNonce] of [['cảm ơn', 'q-thanks'], ['@An cảm ơn em nhiều', 'q-thanks-2']] as const) {
      expect(await a.groups.send({ id: g.id, text, clientNonce })).toMatchObject({ wakes: [], route: { reason: 'ack', botIds: [] } })
    }
    const r = await a.groups.send({ id: g.id, text: 'được', clientNonce: 'q2' })
    expect(r.route).toMatchObject({ reason: 'floor', botIds: [b1] })
    expect(r.wakes).toEqual([{ botId: b1, runId, mode: 'steer' }])
  } finally { await a.groups.stop({ id: g.id }); p.restore() }
})

test('nhắn nhóm khi lượt của bot đã bấm Dừng mà chưa dừng xong: mở lượt mới, không lái vào lượt đó', async () => {
  const g = await a.groups.create({ spaceId, name: 'Dừng rồi nhắn', botIds: [b1, b3] })
  const p = patchInternal(async (path) => (path === 'groups/wake' ? { accepted: true } : path === 'groups/stop' ? { liveSubagents: 0, failedStale: 0 } : undefined))
  try {
    const runId = (await a.groups.send({ id: g.id, text: '@An làm đi', clientNonce: 's1' })).wakes[0]!.runId
    await api.deps.systemDb.update(schema.run).set({ status: 'running' }).where(eq(schema.run.id, runId))
    // Lệnh dừng chưa tới runtime: dấu Dừng đã phải có ở DB.
    expect(await a.groups.stop({ id: g.id })).toEqual({ stopped: true })
    const r = await a.groups.send({ id: g.id, text: '@An đổi ý rồi', clientNonce: 's2' })
    expect(r.wakes).toEqual([{ botId: b1, runId: expect.any(String), mode: 'new' }])
    expect(r.wakes[0]!.runId).not.toBe(runId)
  } finally { await a.groups.stop({ id: g.id }); p.restore() }
})

test('nhắn nhóm khi lệnh Dừng nhóm còn đang chạy dở: lượt của tin mới không bị huỷ theo, tin tới bot', async () => {
  const g = await a.groups.create({ spaceId, name: 'Dừng dở', botIds: [b1, b3] })
  const sup = api.rt!.supervisor, cancel = sup.cancel
  let sent: { wakes: Array<{ runId: string }> } | undefined
  mock.script({ when: textIncludes('TREO việc cũ'), delayMs: 20_000, reply: { text: 'việc cũ' } })
  try {
    const first = (await a.groups.send({ id: g.id, text: '@An TREO việc cũ', clientNonce: 'd1' })).wakes[0]!.runId
    await until(() => statusOf(first), (s) => s === 'running')
    // Tin tới sau khi phiên đã nhận lệnh dừng, trước khi lệnh Dừng nhóm làm xong.
    sup.cancel = async (...x) => { const r = await cancel.apply(sup, x); if (x[0].startsWith(b1)) sent = await a.groups.send({ id: g.id, text: '@An tin sau Dừng', clientNonce: 'd2' }); return r }
    await a.groups.stop({ id: g.id })
    sup.cancel = cancel
    await until(() => statusOf(sent!.wakes[0]!.runId), (s) => s === 'completed')
    expect(carrying('tin sau Dừng').length).toBeGreaterThan(0)
  } finally { sup.cancel = cancel; await a.groups.stop({ id: g.id }) }
})

test('nhắn nhóm cho bot đang rảnh khi lệnh Dừng nhóm chưa tới phiên của bot: lượt mới vẫn chạy', async () => {
  const g = await a.groups.create({ spaceId, name: 'Rảnh mà Dừng', botIds: [b1, b3] })
  const sup = api.rt!.supervisor, cancel = sup.cancel
  let sent: { wakes: Array<{ runId: string }> } | undefined
  mock.script({ when: textIncludes('tin khi đang Dừng'), delayMs: 3_000, reply: { text: 'đã đọc' } })
  try {
    sup.cancel = async (...x) => {
      if (x[0].startsWith(b1) && !sent) {
        sent = await a.groups.send({ id: g.id, text: '@An tin khi đang Dừng', clientNonce: 'i1' })
        await until(() => statusOf(sent!.wakes[0]!.runId), (s) => s === 'running')
      }
      return cancel.apply(sup, x)
    }
    await a.groups.stop({ id: g.id })
    sup.cancel = cancel
    await until(() => statusOf(sent!.wakes[0]!.runId), (s) => s === 'completed' || s === 'cancelled')
    expect(await statusOf(sent!.wakes[0]!.runId)).toBe('completed')
    expect(carrying('tin khi đang Dừng').length).toBeGreaterThan(0)
  } finally { sup.cancel = cancel; await a.groups.stop({ id: g.id }) }
})

test('GĐ 2: có Model phụ thì tin không gọi ai chờ router, rồi đúng bot được chọn trả lời', async () => {
  const g = await a.groups.create({ spaceId, name: 'Router', botIds: [b1, b3] })
  // Chưa khai Model phụ: bot chính trả lời ngay, log ghi lý do.
  const before = await a.groups.send({ id: g.id, text: 'chưa có model phụ', clientNonce: 'rt0' })
  expect(before.wakes).toMatchObject([{ botId: b1 }])
  expect(await routeOf(before.messageId)).toMatchObject({ status: 'decided', stage: 'fallback', errorCode: 'no_helper' })
  await idle(g.id)
  // Người khác hỏi: Minh Anh đang được bot An giữ lượt nói nên không đi tới router.
  await a.admin.memoryReview.set({ helperModel: `${credId}/mock-a` })
  mock.script({ when: (r) => r.lastUserText.includes('<message>') && r.lastUserText.includes('ai soạn báo giá'), reply: { text: '{"bot":2,"reason":"fits_role"}' } })
  try {
    const { eventSeq } = await a.groups.history({ id: g.id })
    const r = await bao.groups.send({ id: g.id, text: 'ai soạn báo giá giúp?', clientNonce: 'rt1' })
    expect(r).toMatchObject({ wakes: [], route: { status: 'pending' } })
    const seen = await collect(g.id, eventSeq, (e) => e.type === 'group.routed' && e.route.status === 'decided')
    expect(seen.at(-1)).toMatchObject({ route: { messageId: r.messageId, reason: 'fits_role', botIds: [b3] } })
    const row = (await routeOf(r.messageId))!
    expect(row).toMatchObject({ stage: 'model', status: 'decided', selectedBotIds: [b3] })
    await until(() => statusOf(row.runIds[0]!), (s) => s === 'completed')
    // Mở lại nhóm: history trả đủ dòng chọn bot của tin trong trang và lượt đã im lặng.
    const route = { messageId: r.messageId, status: 'decided', reason: 'fits_role', botIds: [b3], runIds: row.runIds }
    expect(await a.groups.history({ id: g.id })).toMatchObject({ routes: expect.arrayContaining([route]), skippedRuns: [] })
    await api.deps.systemDb.update(schema.run).set({ skipped: true }).where(eq(schema.run.id, row.runIds[0]!))
    expect((await bao.groups.history({ id: g.id })).skippedRuns).toEqual(row.runIds)
  } finally { await a.admin.memoryReview.set({ helperModel: null }) }
})

test('GĐ 2: gọi hai bot thì judge chọn, chỉ bot được nhờ chạy', async () => {
  const g = await a.groups.create({ spaceId, name: 'Judge', botIds: [b1, b3] })
  await a.admin.memoryReview.set({ helperModel: `${credId}/mock-a` })
  mock.script({ when: (r) => r.lastUserText.includes('<message>') && r.lastUserText.includes('gửi số cho'), reply: { text: '{"asked":[1]}' } })
  try {
    const { eventSeq } = await a.groups.history({ id: g.id })
    const r = await a.groups.send({ id: g.id, text: '@An gửi số cho @Cuong', clientNonce: 'jd1' })
    expect(r).toMatchObject({ wakes: [], route: { status: 'pending', reason: 'multi_direct' } })
    const seen = await collect(g.id, eventSeq, (e) => e.type === 'group.routed' && e.route.status === 'decided')
    expect(seen.at(-1)).toMatchObject({ route: { messageId: r.messageId, reason: 'multi_direct', botIds: [b1] } })
    const row = (await routeOf(r.messageId))!
    expect(row).toMatchObject({ stage: 'model', status: 'decided', selectedBotIds: [b1] })
    await until(() => statusOf(row.runIds[0]!), (s) => s === 'completed')
    expect(await api.deps.systemDb.select({ botId: schema.run.botId, mayPass: schema.run.mayPass }).from(schema.run).where(eq(schema.run.threadId, g.threadId))).toEqual([{ botId: b1, mayPass: false }])
  } finally { await a.admin.memoryReview.set({ helperModel: null }) }
})

test('GĐ 2: Dừng cả nhóm huỷ tin đang chờ router; tin kế tiếp của cùng người lúc đó cũng chờ router', async () => {
  const g = await a.groups.create({ spaceId, name: 'Dừng router', botIds: [b1, b3] })
  await a.admin.memoryReview.set({ helperModel: `${credId}/mock-a` })
  const p = patchInternal(async (path) => (path === 'groups/route' ? { accepted: true } : undefined))
  try {
    const r = await a.groups.send({ id: g.id, text: 'câu này sẽ bị dừng', clientNonce: 'rt2' })
    const next = await a.groups.send({ id: g.id, text: 'câu này cũng vậy', clientNonce: 'rt3' })
    expect(next.route).toMatchObject({ status: 'pending', reason: 'needs_model' })
    const before = await bao.groups.history({ id: g.id })
    expect(before.routes.map((x) => [x.messageId, x.status])).toEqual(expect.arrayContaining([[r.messageId, 'pending'], [next.messageId, 'pending']]))
    await a.groups.stop({ id: g.id })
    expect((await routeOf(r.messageId))!.status).toBe('cancelled')
    expect((await routeOf(next.messageId))!.status).toBe('cancelled')
    // Người khác đang mở nhóm cũng thấy dòng "Đang chọn bot…" mất.
    const ids = [r.messageId, next.messageId]
    const events = await collect(g.id, before.eventSeq, (e) => { if (e.type === 'group.routed' && e.route.status === 'cancelled') ids.splice(ids.indexOf(e.route.messageId), 1); return !ids.length }, 5_000)
    expect(events.map((e) => (e.type === 'group.routed' ? [e.route.messageId, e.route.status] : e.type)).sort()).toEqual([[r.messageId, 'cancelled'], [next.messageId, 'cancelled']].sort())
  } finally { p.restore(); await a.admin.memoryReview.set({ helperModel: null }) }
})

test('GĐ 2: gọi nhiều bot có bot không dùng được: ghi chú đăng đúng một lần, cả sau khi judge chọn xong', async () => {
  const sys = api.deps.systemDb
  const off = await mkBot(a, spaceId, 'Dung')
  const g = await a.groups.create({ spaceId, name: 'Ghi chú', botIds: [b1, off, b3] })
  await sys.update(schema.bot).set({ modelProvider: null, modelId: null }).where(eq(schema.bot.id, off))
  await a.admin.memoryReview.set({ helperModel: `${credId}/mock-a` })
  mock.script({ when: (r) => r.lastUserText.includes('<message>') && r.lastUserText.includes('cùng rà hợp đồng'), reply: { text: '{"asked":[1,2]}' } })
  try {
    const { eventSeq } = await a.groups.history({ id: g.id })
    const r = await a.groups.send({ id: g.id, text: '@An @Dung @Cuong cùng rà hợp đồng', clientNonce: 'nt1' })
    expect(r).toMatchObject({ wakes: [], route: { status: 'pending', reason: 'multi_direct' } })
    const seen = await collect(g.id, eventSeq, (e) => e.type === 'group.routed' && e.route.status === 'decided')
    expect(seen.at(-1)).toMatchObject({ route: { messageId: r.messageId, botIds: [b1, b3] } })
    await idle(g.id)
    const notes = (await a.groups.history({ id: g.id })).messages.filter((m) => JSON.stringify(m.blocks).includes('chưa nhận việc được'))
    expect(notes.map((m) => [m.role, m.blocks])).toEqual([['system', [{ type: 'text', text: 'Dung chưa nhận việc được.' }]]])
  } finally { await a.admin.memoryReview.set({ helperModel: null }) }
})

test('GĐ 2: chỉ chủ bot hoặc quản trị đổi được tự trả lời; nhóm trả tên người, không có email', async () => {
  const g = await a.groups.create({ spaceId, name: 'Cờ', botIds: [b1, b3] })
  await expect(bao.groups.update({ id: g.id, autoReply: { botId: b1, on: false } })).rejects.toMatchObject({ code: 'FORBIDDEN', message: expect.stringContaining('đổi Tự trả lời') })
  expect((await a.groups.get({ id: g.id })).members.map((m) => m.autoReply)).toEqual([true, true])
  const u = await a.groups.update({ id: g.id, autoReply: { botId: b1, on: false } })
  expect(u.members.map((m) => m.autoReply)).toEqual([false, true])
  expect(u.people.map((p) => p.name).sort()).toEqual(['Minh Anh', 'Phạm Quốc Bảo'])
  expect(JSON.stringify(u.people)).not.toContain('@')
  expect(u.helperReady).toBe(false)
})
