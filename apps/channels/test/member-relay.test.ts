import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { appendEvent, schema, sealChannelCredential, type ProductEvent } from '@aris/db'
import type { FakeSlack, SlackPosted } from '@aris/testkit'
import { memberAction } from '../src/member/actions.ts'
import { MemberRelay } from '../src/member/relay.ts'
import { loadChannel } from '../src/store.ts'
import type { MemberAnswerP } from '../src/member/api.ts'
import type { Harness } from './harness.ts'
import { seedRun, startMemberHarness } from './member-setup.ts'

let h: Harness, sl: FakeSlack, relay: MemberRelay, relay2: MemberRelay
let dmId: string, groupId: string
const arisThread = 'th-minh'
const answers: MemberAnswerP[] = []
let msgSeq = 1

const bot = (runId: string, blocks: Array<Record<string, unknown>>, id = `am-${msgSeq++}`) =>
  ({ id, seq: msgSeq, role: 'bot' as const, blocks: blocks as never, runId, createdAt: h.now(), replyToId: null, reactions: [], authorId: null, via: null })
const ev = async (type: 'thread.message.created' | 'thread.message.updated' | 'run.failed' | 'run.completed' | 'run.cost', payload: unknown) =>
  h.db.transaction((tx) => appendEvent(tx, h.master, { threadId: arisThread, event: (type.startsWith('thread.') ? { type, message: payload } : payload) as ProductEvent }))
const runRow = async (id = 'r1') => (await h.db.select().from(schema.channelMemberRun).where(eq(schema.channelMemberRun.runId, id)))[0]!
const drain = async () => { while (await h.outbox.tick()) { /* gửi hết */ } }
const labels = (p: SlackPosted) => ((p.blocks as Array<{ type: string; elements?: Array<{ action_id?: string; text?: { text: string } }> }>).find((b) => b.type === 'actions')?.elements ?? [])
  .filter((e) => e.action_id === 'aris_btn').map((e) => e.text!.text)
const until = async (fn: () => Promise<boolean>, ms: number) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return; await new Promise((r) => setTimeout(r, 20)) } throw new Error('quá hạn') }
const addRun = async (runId: string, channelThreadId: string, afterSeq: number) => {
  await seedRun(h, { runId, userId: 'minh', botId: 'b1' })
  await h.db.insert(schema.channelMemberRun).values({ runId, orgId: 'o1', channelId: 'slm', channelThreadId, userId: 'minh', externalUserId: 'U-minh', arisThreadId: arisThread, botId: 'b1', afterSeq, createdAt: h.now() })
}

beforeAll(async () => {
  ({ h, sl } = await startMemberHarness())
  h.d.member = { send: async () => { throw new Error('không dùng') }, async answer(p) { answers.push(p) }, session: async () => { throw new Error('không dùng') } }
  await h.db.insert(schema.channelMemberLink).values({ channelId: 'slm', externalUserId: 'U-minh', userId: 'minh', orgId: 'o1', email: 'minh@anphat.vn' })
  const [dm] = await h.db.insert(schema.channelThread).values({ orgId: 'o1', channelId: 'slm', kind: 'direct', externalId: 'D-minh', state: 'bot', lastMessageAt: h.now() }).returning()
  const [gr] = await h.db.insert(schema.channelThread).values({ orgId: 'o1', channelId: 'slm', kind: 'group', externalId: 'C-nhom', state: 'bot', lastMessageAt: h.now() }).returning()
  dmId = dm!.id; groupId = gr!.id
  await addRun('r1', dmId, 0)
  relay = new MemberRelay(h.d); relay2 = new MemberRelay(h.d)
})
afterAll(async () => { await relay.stop(); await relay2.stop(); await h.close(); await sl.close() })

test('tin bot của lượt → hàng đợi gửi ra đúng hội thoại Slack; tin của lượt khác không gửi; con trỏ tiến', async () => {
  await seedRun(h, { runId: 'r-khac', userId: 'minh', botId: 'b1' })
  await ev('thread.message.created', bot('r1', [{ type: 'text', text: 'Doanh số tuần này 120 triệu.' }]))
  await ev('thread.message.created', bot('r-khac', [{ type: 'text', text: 'không phải lượt này' }]))
  await ev('thread.message.created', { ...bot('r1', [{ type: 'text', text: 'tin của người' }]), role: 'user' })
  expect(await relay.tick(arisThread)).toBe(1)
  await drain()
  expect(sl.posted.map((p) => p.text)).toEqual(['Doanh số tuần này 120 triệu.'])
  expect(sl.posted.at(-1)).toMatchObject({ method: 'chat.postMessage', channel: 'D-minh' })
  expect((await runRow()).afterSeq).toBe(3)
  expect(await relay.tick(arisThread)).toBe(0)
})

let k1Ts = ''
test('thẻ duyệt tool chờ → hai nút; hỏi chọn một ≤5 → nút từng lựa chọn; chọn nhiều / bí mật → chữ kèm link aris; đúng thứ tự', async () => {
  await ev('thread.message.created', bot('r1', [{ type: 'card', card: { kind: 'tool-approval', id: 'k1', botId: 'b1', tool: 'gmail_send', summary: 'Gửi báo giá cho chị Hạnh', state: 'waiting' } }]))
  await ev('thread.message.created', bot('r1', [{ type: 'card', card: { kind: 'ask', id: 'k2', botId: 'b1', question: 'Gửi bản nào?', options: ['Bản A', 'Bản B'], multiple: false, allowText: false, state: 'waiting' } }]))
  await ev('thread.message.created', bot('r1', [{ type: 'card', card: { kind: 'ask', id: 'k4', botId: 'b1', question: 'Chọn nhiều?', options: ['X', 'Y'], multiple: true, state: 'waiting' } }]))
  await ev('thread.message.created', bot('r1', [{ type: 'card', card: { kind: 'secret-request', id: 'k3', botId: 'b1', state: 'waiting' } }]))
  // Thẻ của bot khác / thẻ lạ: bỏ.
  await ev('thread.message.created', bot('r1', [{ type: 'card', card: { kind: 'tool-approval', id: 'k5', botId: 'b9', tool: 'x', state: 'waiting' } }, { type: 'card', card: { kind: 'memory_saved', id: 'k6', botId: 'b1' } }]))
  expect(await relay.tick(arisThread)).toBe(4)
  await drain()
  const [a, b, c, s] = sl.posted.slice(-4)
  expect(a!.text).toBe('Tín muốn chạy gmail_send')
  // Hội thoại riêng: giữ tóm tắt tham số.
  expect(JSON.stringify(a!.blocks)).toContain('Gửi báo giá cho chị Hạnh')
  expect(labels(a!)).toEqual(['Cho phép một lần', 'Từ chối'])
  expect(labels(b!)).toEqual(['Bản A', 'Bản B'])
  expect(labels(c!)).toEqual([])
  expect(JSON.stringify(c!.blocks)).toContain('http://localhost:5190/app/b1')
  expect(JSON.stringify(s!.blocks)).toContain('http://localhost:5190/app/b1')
  expect(s!.text).toBe('Tín cần thông tin bí mật')
  k1Ts = a!.ts
  // Value nút trỏ về tin thẻ gốc của đúng kênh.
  const v = (a!.blocks as Array<{ type: string; elements?: Array<{ value?: string }> }>).find((x) => x.type === 'actions')!.elements![0]!.value!
  const [row] = await h.db.select().from(schema.channelMessage).where(eq(schema.channelMessage.id, v.split('|')[0]!))
  expect(row).toMatchObject({ channelId: 'slm', direction: 'out', externalId: k1Ts })
})

test('thẻ đổi trạng thái (web hay nút) → sửa đúng tin Slack đã gửi, bỏ nút, ghi trạng thái; bấm nút cũ → "Thẻ không còn chờ."', async () => {
  const [k1] = (await h.db.select().from(schema.channelMessage).where(eq(schema.channelMessage.externalId, k1Ts)))
  await ev('thread.message.updated', bot('r1', [{ type: 'card', card: { kind: 'tool-approval', id: 'k1', botId: 'b1', tool: 'gmail_send', summary: 'Gửi báo giá cho chị Hạnh', state: 'approved', decision: 'once' } }]))
  expect(await relay.tick(arisThread)).toBe(1)
  await drain()
  expect(sl.posted.at(-1)).toMatchObject({ method: 'chat.update', ts: k1Ts, channel: 'D-minh' })
  expect(JSON.stringify(sl.posted.at(-1)!.blocks)).toContain('Đã cho phép một lần')
  expect(JSON.stringify(sl.posted.at(-1)!.blocks)).not.toContain('aris_btn')
  // Tin sửa không ghi mã tin mới; tin gốc giữ mã.
  const [orig] = await h.db.select().from(schema.channelMessage).where(eq(schema.channelMessage.id, k1!.id))
  expect(orig!.externalId).toBe(k1Ts)
  const said: string[] = []
  const ch = (await loadChannel(h.db, 'slm'))!
  expect(await memberAction(h.d, ch, { type: 'action', thread: { kind: 'direct', externalId: 'D-minh' }, from: { externalId: 'U-minh', name: 'Minh' }, value: `${k1!.id}|once`, messageExternalId: k1Ts, at: h.now(), respond: (t) => said.push(t) })).toBe('stale')
  expect(said).toEqual(['Thẻ không còn chờ.'])
  expect(answers).toEqual([])
  // Tin sửa (replaces_id) không phải nút bấm được.
  const [rep] = await h.db.select().from(schema.channelMessage).where(eq(schema.channelMessage.replacesId, k1!.id))
  expect(await memberAction(h.d, ch, { type: 'action', thread: { kind: 'direct', externalId: 'D-minh' }, from: { externalId: 'U-minh', name: 'Minh' }, value: `${rep!.id}|once`, messageExternalId: k1Ts, at: h.now() })).toBe('ignored')
})

test('thẻ đổi trạng thái khi tin gốc chưa gửi: lần gửi đầu đã là trạng thái mới (không có tin sửa)', async () => {
  await ev('thread.message.created', bot('r1', [{ type: 'card', card: { kind: 'tool-approval', id: 'k7', botId: 'b1', tool: 'drive', summary: 's', state: 'waiting' } }]))
  await relay.tick(arisThread)
  await ev('thread.message.updated', bot('r1', [{ type: 'card', card: { kind: 'tool-approval', id: 'k7', botId: 'b1', tool: 'drive', summary: 's', state: 'denied' } }]))
  expect(await relay.tick(arisThread)).toBe(0)
  await drain()
  expect(sl.posted.at(-1)).toMatchObject({ method: 'chat.postMessage' })
  expect(JSON.stringify(sl.posted.at(-1)!.blocks)).toContain('Đã từ chối')
  expect(JSON.stringify(sl.posted.at(-1)!.blocks)).not.toContain('aris_btn')
})

test('outbox: tin sửa trỏ tới tin của hội thoại/kênh khác hay tin vào → không sửa', async () => {
  const before = sl.posted.length
  const { insertMessage, enqueue } = await import('../src/store.ts')
  const ch = (await loadChannel(h.db, 'slm'))!
  const id = await h.db.transaction(async (tx) => {
    const inId = await insertMessage(tx, h.master, { ch, threadId: dmId, direction: 'in', sender: 'contact', text: null, externalId: '3.3' })
    const id = await insertMessage(tx, h.master, { ch, threadId: dmId, direction: 'out', sender: 'bot', text: 't', card: { botId: 'b1', cardId: 'z', cardKind: 'approval', title: 't', body: 'b', state: 'done', done: 'Đã xử lý', runId: 'r1' }, replacesId: inId! })
    await enqueue(tx, ch, id!, h.now())
    return id!
  })
  await drain()
  expect(sl.posted.length).toBe(before)
  const [o] = await h.db.select().from(schema.channelOutbox).where(eq(schema.channelOutbox.messageId, id))
  expect(o).toMatchObject({ state: 'failed', lastError: 'gone' })
})

test('LISTEN aris_events: appendEvent ở kết nối khác đánh thức relay trong < 1 giây (không chờ vòng quét)', async () => {
  await addRun('r2', groupId, (await runRow()).afterSeq)
  await relay.start(() => h.listenClient(), 60_000)
  const before = (await h.db.select().from(schema.channelOutbox)).length
  await h.db.transaction((tx) => appendEvent(tx, h.master, { threadId: arisThread, event: { type: 'thread.message.created', message: bot('r2', [{ type: 'text', text: 'nhanh' }]) } }))
  await until(async () => (await h.db.select().from(schema.channelOutbox)).length > before, 1000)
  await drain()
  // Lượt nhóm: trả lời đăng lại vào nhóm.
  expect(sl.posted.at(-1)).toMatchObject({ method: 'chat.postMessage', channel: 'C-nhom', text: 'nhanh' })
  await relay.stop()
})

test('review T6: nhóm — thẻ duyệt tool chỉ tên việc + nút, không tóm tắt tham số; lựa chọn 120 ký tự lưu nguyên, bấm nút trả đúng chuỗi đầy đủ', async () => {
  const long = 'Phương án gửi báo giá '.padEnd(120, 'x')
  expect(long).toHaveLength(120)
  await ev('thread.message.created', bot('r2', [{ type: 'card', card: { kind: 'tool-approval', id: 'g1', botId: 'b1', tool: 'gmail_send', summary: 'Gửi bảng lương cho chị Hạnh', state: 'waiting' } }]))
  await ev('thread.message.created', bot('r2', [{ type: 'card', card: { kind: 'ask', id: 'g2', botId: 'b1', question: 'Chọn?', options: ['Ngắn', long], multiple: false, allowText: false, state: 'waiting' } }]))
  expect(await relay.tick(arisThread)).toBe(2)
  await drain()
  const [g, q] = sl.posted.slice(-2)
  expect(g).toMatchObject({ channel: 'C-nhom', text: 'Tín muốn chạy gmail_send' })
  expect(JSON.stringify(g!.blocks)).not.toContain('bảng lương')
  expect(labels(g!)).toEqual(['Cho phép một lần', 'Từ chối'])
  // Nhãn nút cắt lúc dựng Block Kit; value là chỉ số, ngắn.
  expect(labels(q!)[0]).toBe('Ngắn')
  expect(Array.from(labels(q!)[1]!)).toHaveLength(75)
  const value = (q!.blocks as Array<{ type: string; elements?: Array<{ value?: string }> }>).find((x) => x.type === 'actions')!.elements![1]!.value!
  expect(value.length).toBeLessThanOrEqual(2000)
  const ch = (await loadChannel(h.db, 'slm'))!
  expect(await memberAction(h.d, ch, { type: 'action', thread: { kind: 'group', externalId: 'C-nhom' }, from: { externalId: 'U-minh', name: 'Minh' }, value, messageExternalId: q!.ts, at: h.now() })).toBe('answered')
  expect(answers.at(-1)).toMatchObject({ kind: 'ask', cardId: 'g2', runId: 'r2', answer: long })
})

test('run.failed → một câu kèm link aris, done_at; run.completed → done_at; hai relay cùng tick không gửi trùng', async () => {
  await ev('run.failed', { type: 'run.failed', runId: 'r1', error: 'x' })
  await ev('run.completed', { type: 'run.completed', runId: 'r2' })
  const [n1, n2] = await Promise.all([relay.tick(arisThread), relay2.tick(arisThread)])
  expect(n1 + n2).toBe(1)
  expect((await runRow()).doneAt).not.toBeNull()
  expect((await runRow('r2')).doneAt).not.toBeNull()
  await drain()
  expect(sl.posted.at(-1)).toMatchObject({ channel: 'D-minh', text: 'Tín chưa trả lời được. Mở aris để xem: http://localhost:5190/app/b1' })
  // Lượt đã xong: sự kiện sau không đẩy.
  await ev('thread.message.created', bot('r1', [{ type: 'text', text: 'muộn' }]))
  expect(await relay.tick()).toBe(0)
})

test('NC15b: run.cost show true gửi dòng chi phí (đúng tiền tệ công ty); show false và lượt phòng không gửi', async () => {
  const seq = (await runRow()).afterSeq
  await addRun('rc1', dmId, seq); await addRun('rc2', dmId, seq); await addRun('rc3', groupId, seq)
  await h.db.update(schema.run).set({ trigger: 'room' }).where(eq(schema.run.id, 'rc3'))
  const cost = (show: boolean) => ({ usd: 0.1341, tokens: 18_400, estimated: false, unpriced: false, share: 0.82, show })
  const before = sl.posted.length
  await ev('run.cost', { type: 'run.cost', runId: 'rc1', cost: cost(true) })
  await ev('run.completed', { type: 'run.completed', runId: 'rc1' })
  await ev('run.cost', { type: 'run.cost', runId: 'rc2', cost: cost(false) })
  await ev('run.completed', { type: 'run.completed', runId: 'rc2' })
  await ev('run.cost', { type: 'run.cost', runId: 'rc3', cost: cost(true) })
  await ev('run.completed', { type: 'run.completed', runId: 'rc3' })
  await relay.tick(arisThread)
  await drain()
  expect(sl.posted.slice(before).map((p) => [p.channel, p.text])).toEqual([['D-minh', '0,13 USD · 18.400 token · tháng này 82% trần']])
  expect((await runRow('rc1')).doneAt).not.toBeNull()

  // Công ty tính bằng VND: dòng chi phí đổi theo tỉ giá.
  await h.db.insert(schema.orgPolicy).values({ orgId: 'o1', currency: 'VND', vndPerUsd: '25500' }).onConflictDoUpdate({ target: schema.orgPolicy.orgId, set: { currency: 'VND', vndPerUsd: '25500' } })
  await addRun('rc4', dmId, (await runRow('rc1')).afterSeq)
  await ev('run.cost', { type: 'run.cost', runId: 'rc4', cost: cost(true) })
  await ev('run.completed', { type: 'run.completed', runId: 'rc4' })
  await relay.tick(arisThread)
  await drain()
  expect(sl.posted.at(-1)).toMatchObject({ channel: 'D-minh', text: '3.420 đ · 18.400 token · tháng này 82% trần' })
  await h.db.delete(schema.orgPolicy).where(eq(schema.orgPolicy.orgId, 'o1'))
})

test('NC15b: lượt dừng vì chạm trần (end_reason budget_exceeded) gửi câu dừng kèm số; thẻ không có số thì câu chung; lỗi thường giữ câu cũ', async () => {
  const seq = (await runRow('rc1')).afterSeq
  await addRun('rb1', dmId, seq); await addRun('rb2', dmId, seq); await addRun('rb3', dmId, seq)
  await h.db.update(schema.run).set({ endReason: 'budget_exceeded' }).where(inArray(schema.run.id, ['rb1', 'rb2']))
  const sys = (runId: string, card: Record<string, unknown>, id = `sy-${msgSeq++}`) =>
    ({ id, seq: msgSeq, role: 'system' as const, blocks: [{ type: 'card' as const, card }], runId, createdAt: h.now(), replyToId: null, reactions: [], authorId: null, via: null })
  const before = sl.posted.length
  await ev('thread.message.created', sys('rb1', { kind: 'budget_stop', scope: 'bot', scopeId: 'b1', name: 'Bot Tín', spentUsd: 12, limitUsd: 10, resetsAt: '2026-12-01T00:00:00Z' }))
  await ev('run.failed', { type: 'run.failed', runId: 'rb1', error: 'Chạm trần chi tiêu' })
  await ev('thread.message.created', sys('rb2', { kind: 'budget_stop', figures: false, scope: 'org', scopeId: 'o1', name: '', spentUsd: 0, limitUsd: 0, resetsAt: '' }))
  await ev('run.failed', { type: 'run.failed', runId: 'rb2', error: 'Chạm trần chi tiêu' })
  await ev('run.failed', { type: 'run.failed', runId: 'rb3', error: 'x' })
  await relay.tick(arisThread)
  await drain()
  expect(sl.posted.slice(before).map((p) => p.text)).toEqual([
    'Tín: Em tạm dừng vì Bot Tín đã chạm trần chi tiêu tháng này (12,00 USD / 10,00 USD). Mở lại ngày 1 tháng sau hoặc khi admin nâng trần.',
    'Tín: Em tạm dừng vì đã chạm trần chi tiêu. Mở lại ngày 1 tháng sau hoặc khi admin nâng trần.',
    'Tín chưa trả lời được. Mở aris để xem: http://localhost:5190/app/b1',
  ])
})

test('GĐ 3: lượt đỗ vì ngân sách: gửi một câu tạm dừng, thẻ đổi trạng thái không gửi lại', async () => {
  const seq = (await runRow('rc1')).afterSeq
  await addRun('rp-b', dmId, seq)
  const card = { kind: 'budget_stop', state: 'waiting', scope: 'bot', scopeId: 'b1', name: 'Bot Tín', spentUsd: 12, limitUsd: 10, resetsAt: '2026-12-01T00:00:00Z' }
  const msg = { id: 'sy-park', seq: msgSeq++, role: 'system' as const, blocks: [{ type: 'card' as const, card }], runId: 'rp-b', createdAt: h.now(), replyToId: null, reactions: [], authorId: null, via: null }
  const before = sl.posted.length
  await ev('thread.message.created', msg)
  await ev('thread.message.updated', { ...msg, blocks: [{ type: 'card' as const, card: { ...card, state: 'resumed' } }] })
  await relay.tick(arisThread)
  await drain()
  expect(sl.posted.slice(before).map((p) => p.text)).toEqual(['Tín: Em tạm dừng vì Bot Tín đã chạm trần chi tiêu tháng này (12,00 USD / 10,00 USD). Em sẽ tự làm tiếp khi có ngân sách.'])
})

test('GĐ 3: trong nhóm, câu tạm dừng vì ngân sách không nêu số tiền và tên trần', async () => {
  await addRun('rp-g', groupId, (await runRow('rc1')).afterSeq)
  const card = { kind: 'budget_stop', state: 'waiting', scope: 'bot', scopeId: 'b1', name: 'Bot Tín', spentUsd: 12, limitUsd: 10, resetsAt: '2026-12-01T00:00:00Z' }
  const before = sl.posted.length
  await ev('thread.message.created', { id: 'sy-park-g', seq: msgSeq++, role: 'system' as const, blocks: [{ type: 'card' as const, card }], runId: 'rp-g', createdAt: h.now(), replyToId: null, reactions: [], authorId: null, via: null })
  await relay.tick(arisThread)
  await drain()
  expect(sl.posted.slice(before).map((p) => p.text)).toEqual(['Tín: Em tạm dừng vì đã chạm trần chi tiêu. Em sẽ tự làm tiếp khi có ngân sách.'])
})

test('lượt đỗ vì model gián đoạn: báo một câu, cập nhật dòng trạng thái không gửi lại', async () => {
  await addRun('rp-o', dmId, (await runRow('rc1')).afterSeq)
  const card = { kind: 'model_outage', state: 'waiting', botId: 'b1', retryAt: '2026-12-01T00:00:00Z' }
  const msg = { id: 'sy-outage', seq: msgSeq++, role: 'system' as const, blocks: [{ type: 'card' as const, card }], runId: 'rp-o', createdAt: h.now(), replyToId: null, reactions: [], authorId: null, via: null }
  const before = sl.posted.length
  await ev('thread.message.created', msg)
  await ev('thread.message.updated', { ...msg, blocks: [{ type: 'card' as const, card: { ...card, state: 'resumed' } }] })
  await relay.tick(arisThread)
  await drain()
  expect(sl.posted.slice(before).map((p) => p.text)).toEqual(['Tín: AI đang gián đoạn, em sẽ tự thử lại và trả lời khi AI hoạt động lại.'])
})

test('lượt hỏng vì chạm trần trong nhóm kênh không nêu số tiền và tên trần', async () => {
  await addRun('rb-g', groupId, (await runRow('rc1')).afterSeq)
  await h.db.update(schema.run).set({ endReason: 'budget_exceeded' }).where(eq(schema.run.id, 'rb-g'))
  const card = { kind: 'budget_stop', scope: 'bot', scopeId: 'b1', name: 'Bot Tín', spentUsd: 12, limitUsd: 10, resetsAt: '2026-12-01T00:00:00Z' }
  const before = sl.posted.length
  await ev('thread.message.created', { id: 'sy-fail-g', seq: msgSeq++, role: 'system' as const, blocks: [{ type: 'card' as const, card }], runId: 'rb-g', createdAt: h.now(), replyToId: null, reactions: [], authorId: null, via: null })
  await ev('run.failed', { type: 'run.failed', runId: 'rb-g', error: 'Chạm trần chi tiêu' })
  await relay.tick(arisThread)
  await drain()
  expect(sl.posted.slice(before).map((p) => p.text)).toEqual(['Tín: Em tạm dừng vì đã chạm trần chi tiêu. Mở lại ngày 1 tháng sau hoặc khi admin nâng trần.'])
})

test('GĐ 6E3 lượt phòng (run.trigger room): bỏ khối tóm tắt, [im lặng] không gửi, lỗi không báo vào nhóm; lượt 6E1 giữ nguyên chữ', async () => {
  const seq = (await runRow()).afterSeq
  await addRun('rp1', groupId, seq); await addRun('rp2', groupId, seq); await addRun('rd1', dmId, seq)
  await h.db.update(schema.run).set({ trigger: 'room' }).where(inArray(schema.run.id, ['rp1', 'rp2']))
  const before = sl.posted.length
  await ev('thread.message.created', bot('rp1', [{ type: 'text', text: '<digest_summary>2 đơn mới</digest_summary>\nCó 2 đơn mới' }]))
  await ev('thread.message.created', bot('rp1', [{ type: 'text', text: '[im lặng]' }]))
  await ev('run.failed', { type: 'run.failed', runId: 'rp2', error: 'hết hạn mức' })
  await ev('thread.message.created', bot('rd1', [{ type: 'text', text: '[im lặng]' }]))
  await relay.tick(arisThread)
  await drain()
  // Hai hội thoại khác nhau: hàng đợi không giữ thứ tự giữa chúng.
  expect(sl.posted.slice(before).map((p) => [p.channel, p.text]).sort()).toEqual([['C-nhom', 'Có 2 đơn mới'], ['D-minh', '[im lặng]']])
  expect((await runRow('rp2')).doneAt).not.toBeNull()
})

test('NC3 (review I2): thẻ duyệt, câu hỏi ask_human và tin bot có khoá giả gửi ra Slack đã che; nút vẫn trỏ đúng lựa chọn gốc', async () => {
  // Khoá giả ghép lúc chạy.
  const key = `ghp_${Array.from({ length: 36 }, (_, i) => 'abcdefghijklmnopqrstuvwxyz0123456789'[(i * 7) % 36]).join('')}`
  const mask = '[khoá bị che · 40 ký tự]'
  await addRun('r-key', dmId, 0)
  await ev('thread.message.created', bot('r-key', [{ type: 'card', card: { kind: 'tool-approval', id: 'kk1', botId: 'b1', tool: 'shell', summary: `git push https://${key}@github.com/x/y`, state: 'waiting' } }]))
  await ev('thread.message.created', bot('r-key', [{ type: 'card', card: { kind: 'ask', id: 'kk2', botId: 'b1', question: `Dùng khoá ${key}?`, options: [`Dùng ${key}`, 'Không'], multiple: false, allowText: false, state: 'waiting' } }]))
  await ev('thread.message.created', bot('r-key', [{ type: 'text', text: `Khoá là ${key} nhé.` }]))
  expect(await relay.tick(arisThread)).toBe(3)
  await drain()
  const sent = sl.posted.slice(-3)
  expect(JSON.stringify(sent)).not.toContain(key)
  expect(JSON.stringify(sent[0]!.blocks)).toContain(`git push https://${mask}@github.com`)
  expect(labels(sent[1]!)).toEqual([`Dùng ${mask}`, 'Không'])
  expect(JSON.stringify(sent[1]!.blocks)).toContain(`Dùng khoá ${mask}?`)
  expect(sent[2]!.text).toBe(`Khoá là ${mask} nhé.`)
  // Bản lưu giữ nguyên lựa chọn để câu trả lời khớp thẻ của runtime (nút gửi theo chỉ số).
  const v = (sent[1]!.blocks as Array<{ type: string; elements?: Array<{ value?: string }> }>).find((x) => x.type === 'actions')!.elements![0]!.value!
  expect(v.endsWith('|0')).toBe(true)
})

test('GĐ 6E3 lượt phòng xong: token của lượt (usage_record) vào channel_usage của hội thoại nhóm, messages 0; lượt 6E1 không tính', async () => {
  const seq = (await runRow()).afterSeq
  await addRun('rp3', groupId, seq); await addRun('rd2', dmId, seq)
  await h.db.update(schema.run).set({ trigger: 'room' }).where(eq(schema.run.id, 'rp3'))
  const u = (runId: string, i: number, o: number) => ({ orgId: 'o1', spaceId: 's1', botId: 'b1', runId, model: 'm', inputTokens: i, outputTokens: o })
  await h.db.insert(schema.usageRecord).values([u('rp3', 1000, 200), u('rp3', 3000, 300), u('rd2', 9000, 900)])
  const U = schema.channelUsage
  const sum = async (threadId: string) => (await h.db.select().from(U).where(eq(U.threadId, threadId))).reduce((a, x) => [a[0]! + x.messages, a[1]! + x.tokens], [0, 0])
  const [m0, t0] = await sum(groupId)
  await ev('run.completed', { type: 'run.completed', runId: 'rp3' })
  await ev('run.completed', { type: 'run.completed', runId: 'rd2' })
  await relay.tick(arisThread)
  expect(await sum(groupId)).toEqual([m0, t0! + 4500])
  expect(await sum(dmId)).toEqual([0, 0])
  // Lượt đã xong: tick lại không cộng lần nữa.
  await relay.tick(arisThread)
  expect(await sum(groupId)).toEqual([m0, t0! + 4500])
})

test('GĐ 6E3 Task 6B: lượt phòng vừa chuyển lượt (ghi chú pass:<run>) → tin của bot nhắc bot kia (@tài khoản ở đầu nếu chưa nhắc); lượt khác giữ nguyên', async () => {
  const seq = (await runRow()).afterSeq
  await addRun('rp4', groupId, seq); await addRun('rp5', groupId, seq)
  await h.db.update(schema.run).set({ trigger: 'room' }).where(inArray(schema.run.id, ['rp4', 'rp5']))
  await h.db.insert(schema.bot).values({ id: 'b2', orgId: 'o1', spaceId: 's1', ownerId: 'lan', name: 'Mai' })
  await h.db.insert(schema.channel).values({ id: 'slm2', orgId: 'o1', spaceId: 's1', ownerId: 'lan', kind: 'slack', name: 'Mai Slack', defaultBotId: 'b2', autoReplyStrangers: false, audience: 'member',
    credential: sealChannelCredential(h.master, 'slm2', { kind: 'slack', botToken: 'xoxb-2-aaaaaaaaaaaa', appToken: 'xapp-2-bbbbbbbbbbbb' }), externalRef: 'T1:U-mai' })
  await h.db.insert(schema.channelRoom).values({ id: 'rmx', orgId: 'o1', spaceId: 's1', platform: 'slack', externalId: 'T1:C-nhom', audience: 'member', title: '#nhom' })
  await h.db.insert(schema.channelMessage).values({ orgId: 'o1', channelId: 'slm', threadId: groupId, direction: 'out', sender: 'system', roomId: 'rmx', externalMsgId: 'pass:rp4', targetChannelId: 'slm2', seenByBot: true })
  const before = sl.posted.length
  await ev('thread.message.created', bot('rp4', [{ type: 'text', text: 'Phần doanh số nhờ chị xem giúp.' }]))
  await ev('thread.message.created', bot('rp5', [{ type: 'text', text: 'Dạ em ghi nhận.' }]))
  await relay.tick(arisThread)
  await drain()
  expect(sl.posted.slice(before).map((p) => p.text)).toEqual(['@Mai Phần doanh số nhờ chị xem giúp.', 'Dạ em ghi nhận.'])
})

test('kênh đổi về Khách: thôi đẩy; dòng quá 24 giờ chỉ được đóng khi lượt không còn mở', async () => {
  await addRun('r3', dmId, (await runRow()).afterSeq)
  await h.db.update(schema.channel).set({ audience: 'guest' }).where(eq(schema.channel.id, 'slm'))
  await ev('thread.message.created', bot('r3', [{ type: 'text', text: 'không đi' }]))
  expect(await relay.tick(arisThread)).toBe(0)
  await h.db.update(schema.channel).set({ audience: 'member' }).where(eq(schema.channel.id, 'slm'))
  h.advance(24 * 3_600_000 + 1)
  // Lượt còn đỗ (chờ ngân sách tới 7 ngày, chờ model tới 24 giờ) hay còn chạy: người nhắn qua kênh vẫn phải nhận được tin kết thúc.
  for (const status of ['parked', 'waiting', 'queued', 'running']) {
    await h.db.update(schema.run).set({ status }).where(eq(schema.run.id, 'r3'))
    await relay.tick()
    expect((await runRow('r3')).doneAt, status).toBeNull()
  }
  await h.db.update(schema.run).set({ status: 'failed' }).where(eq(schema.run.id, 'r3'))
  await relay.tick()
  expect((await runRow('r3')).doneAt).not.toBeNull()
})

test('NC20: relay Thành viên ghi run_id cho câu trả lời của bot, không cho thẻ chi phí', async () => {
  const seq = (await runRow('rc1')).afterSeq
  await addRun('rn1', dmId, seq)
  const known = new Set((await h.db.select({ id: schema.channelMessage.id }).from(schema.channelMessage).where(eq(schema.channelMessage.threadId, dmId))).map((r) => r.id))
  await ev('thread.message.created', bot('rn1', [{ type: 'text', text: 'Câu trả lời NC20.' }]))
  await ev('run.cost', { type: 'run.cost', runId: 'rn1', cost: { usd: 0.1, tokens: 100, estimated: false, unpriced: false, share: 0.1, show: true } })
  await ev('run.completed', { type: 'run.completed', runId: 'rn1' })
  await relay.tick(arisThread)
  const rows = (await h.db.select({ id: schema.channelMessage.id, runId: schema.channelMessage.runId }).from(schema.channelMessage).where(eq(schema.channelMessage.threadId, dmId))).filter((r) => !known.has(r.id))
  // Đúng hai tin mới của lượt: câu trả lời mang run_id, dòng chi phí không.
  expect(rows.map((r) => r.runId).sort()).toEqual([null, 'rn1'])
})

test('lượt Slack đỗ chờ model, tin web xong trước: relay vẫn giữ dòng và gửi câu trả lời khi lượt Slack chạy lại', async () => {
  await h.db.update(schema.channel).set({ audience: 'member' }).where(eq(schema.channel.id, 'slm'))
  await addRun('r-old', dmId, (await runRow()).afterSeq)
  await h.db.update(schema.run).set({ status: 'parked', parkReason: 'model_outage' }).where(eq(schema.run.id, 'r-old'))
  await seedRun(h, { runId: 'r-web', userId: 'minh', botId: 'b1' })
  await ev('thread.message.created', bot('r-web', [{ type: 'text', text: 'riêng trên web' }]))
  await ev('run.completed', { type: 'run.completed', runId: 'r-web' })
  h.advance(24 * 3_600_000 + 1)
  await relay.tick()
  await drain()
  expect(sl.posted.map((p) => p.text)).not.toContain('riêng trên web')
  const before = sl.posted.length
  await ev('thread.message.created', bot('r-old', [{ type: 'text', text: 'trả lời câu hỏi từ Slack' }]))
  await relay.tick()
  await drain()
  expect(sl.posted.slice(before).map((p) => p.text)).toEqual(['trả lời câu hỏi từ Slack'])
})
