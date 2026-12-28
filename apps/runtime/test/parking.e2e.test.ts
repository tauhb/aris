// Đỗ lượt: runtime chết hay tắt êm khi lượt đang chờ duyệt thì lượt `parked`, thẻ vẫn chờ người, thao tác chưa chạy và model không bị gọi thêm.
// Lệnh đã duyệt nóng mà runtime chết giữa chừng thì không rõ đã xong chưa: lượt lỗi và không bao giờ chạy lần hai.
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { advanceParkedRun, createRoutine, readMessage, recordDecision, schema, settleParked } from '@aris/db'
import { parkedClosedNote, UNKNOWN_AFTER_APPROVAL } from '../src/approvals/texts.ts'
import { startRestartHarness, type RestartHarness } from './restart-harness.ts'

let h: RestartHarness
const run = async (id: string) => (await h.db.select().from(schema.run).where(eq(schema.run.id, id)))[0]!
const decisions = (runId: string) => h.db.select().from(schema.approvalDecision).where(eq(schema.approvalDecision.runId, runId))

beforeEach(async () => {
  h = await startRestartHarness()
  const shell = (when: string, command: string) => h.mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText === when, reply: { toolCall: { name: 'shell', args: { command } } } })
  shell('ghi nhanh', `echo x >> ${join(h.dir, 'fast.txt')}`)
  shell('ghi chậm', `echo x >> ${join(h.dir, 'begun.txt')}; sleep 60`)
  await h.start()
}, 60_000)
afterEach(async () => { await h?.close() }, 60_000)

test('SIGKILL runtime khi thẻ đang chờ: mở lại thì lượt parked, thẻ vẫn chờ và đánh dấu parked, thao tác chưa chạy', async () => {
  await h.send('prompt', { runId: 'r1', text: 'ghi nhanh' })
  const card = await h.waitCard('shell')
  const calls = h.modelCalls()
  await h.kill()
  await h.start()
  await vi.waitFor(async () => expect((await run('r1')).status).toBe('parked'), { timeout: 20_000, interval: 100 })
  // Thẻ được đánh dấu ngay sau khi lượt đỗ, không cùng transaction.
  await vi.waitFor(async () => expect(await h.cardAt(card.messageId)).toMatchObject({ state: 'waiting', parked: true }), { timeout: 5_000, interval: 50 })
  const [d] = await decisions('r1')
  expect(d).toMatchObject({ verdict: 'ask', resumable: true })
  expect(d!.parkedAt).not.toBeNull()
  expect(h.lines('fast.txt')).toBe(0)
  expect(h.modelCalls()).toBe(calls)
}, 90_000)

test('SIGTERM (tắt êm) khi thẻ đang chờ: cùng kết quả, runtime thoát và lượt đỗ', async () => {
  await h.send('prompt', { runId: 'r1', text: 'ghi nhanh' })
  const card = await h.waitCard('shell')
  const calls = h.modelCalls()
  await h.terminate()
  expect((await run('r1')).status).toBe('parked')
  expect(await h.cardAt(card.messageId)).toMatchObject({ state: 'waiting', parked: true })
  await h.start()
  expect((await run('r1')).status).toBe('parked')
  expect(await h.cardAt(card.messageId)).toMatchObject({ state: 'waiting', parked: true })
  expect(h.lines('fast.txt')).toBe(0)
  expect(h.modelCalls()).toBe(calls)
}, 90_000)

test('giết runtime khi lệnh đã duyệt đang chạy: lượt failed "Không rõ…", lệnh không chạy lại', async () => {
  await h.send('prompt', { runId: 'r1', text: 'ghi chậm' })
  const card = await h.waitCard('shell')
  await h.send('answer', { cardId: card.id, decision: 'once' })
  await vi.waitFor(() => expect(h.lines('begun.txt')).toBe(1), { timeout: 15_000, interval: 50 })
  await h.kill()
  await h.start()
  await vi.waitFor(async () => expect((await run('r1')).status).toBe('failed'), { timeout: 20_000, interval: 100 })
  expect(((await run('r1')).error as { message: string }).message).toBe(UNKNOWN_AFTER_APPROVAL)
  await new Promise((r) => setTimeout(r, 5_000))
  expect(h.lines('begun.txt')).toBe(1)
}, 90_000)

// ── Duyệt thẻ đỗ và nối lại lượt ─────────────────────────────────────────────────────────────────
const RESUMED = 'Hệ thống đã ngắt'
const out = (cmd: string) => `echo ${cmd} >> ${'${DIR}'}/out.txt`
const resumedCalls = () => h.mock.requests.filter((r) => r.lastRole === 'user' && r.lastUserText.includes(RESUMED)).length
const runs = () => h.db.select().from(schema.run)
/** Kịch bản: prompt `when` gọi shell `first`; lượt tiếp nối (câu nói "Hệ thống đã ngắt") gọi shell `again`. */
function script(when: string, first: string, again = first) {
  const d = (c: string) => c.replaceAll('${DIR}', h.dir)
  h.mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText === when, reply: { toolCall: { name: 'shell', args: { command: d(first) } } } })
  h.mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.includes(RESUMED), reply: { toolCall: { name: 'shell', args: { command: d(again) } } } })
}
/** Đỗ lượt r1 bằng cách giết runtime khi thẻ đang chờ, mở lại. Trả thẻ. */
async function parkR1(text: string) {
  await h.send('prompt', { runId: 'r1', text })
  const card = await h.waitCard('shell')
  await h.kill(); await h.start()
  await vi.waitFor(async () => expect((await run('r1')).status).toBe('parked'), { timeout: 20_000, interval: 100 })
  return card
}
const waitDone = async (id: string, status = 'completed') => {
  try { await vi.waitFor(async () => expect((await run(id)).status).toBe(status), { timeout: 30_000, interval: 100 }) } catch (e) {
    const ds = (await decisions(id)).map((d) => ({ tool: d.tool, v: d.verdict, src: d.source, parked: !!d.parkedAt, applied: !!d.appliedAt, hash: d.actionHash?.slice(0, 6) }))
    throw new Error(`${(e as Error).message}\nREQS=${JSON.stringify(h.mock.requests.map((r) => [r.lastRole, r.lastUserText.slice(0, 14), r.messages.length]))}\nDIAG lines=${h.lines('out.txt')} calls=${h.modelCalls()} resumed=${resumedCalls()} decisions=${JSON.stringify(ds)} run=${JSON.stringify(await run(id))}`)
  }
}

test('đỗ → restart → duyệt: thao tác chạy đúng một lần, cùng run, lượt completed', async () => {
  script('làm A', out('A'))
  const card = await parkR1('làm A')
  // Đỗ và khởi động lại không sinh thông báo "Cần bạn" lần hai.
  const notes = () => h.db.select().from(schema.notification)
  expect(await notes()).toMatchObject([{ type: 'card.approval', userId: 'u1', resolvedAt: null }])
  await h.send('answer', { cardId: card.id, decision: 'once' })
  await waitDone('r1')
  expect(h.lines('out.txt')).toBe(1)
  expect((await runs()).map((r) => r.id)).toEqual(['r1'])
  const done = await notes()
  expect(done).toHaveLength(1)
  expect(done[0]!.resolvedAt).not.toBeNull()
  expect(resumedCalls()).toBeGreaterThanOrEqual(1)
  expect(await h.cardAt(card.messageId)).toMatchObject({ state: 'allowed', decidedBy: 'u1' })
}, 120_000)

test('hai người duyệt cùng lúc: một lượt tiếp nối, người sau nhận ALREADY_DECIDED', async () => {
  script('làm A', out('A'))
  const card = await parkR1('làm A')
  const r = await Promise.allSettled([h.send('answer', { cardId: card.id, decision: 'once' }), h.send('answer', { cardId: card.id, decision: 'once' })])
  expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1)
  const bad = r.find((x) => x.status === 'rejected') as PromiseRejectedResult
  expect(String(bad.reason)).toContain('Đã có người duyệt')
  await waitDone('r1')
  expect(h.lines('out.txt')).toBe(1)
  expect(resumedCalls()).toBe(1)
}, 120_000)

test('duyệt rồi giết runtime trước khi bot gọi lại: mở lại vẫn chạy đúng một lần', async () => {
  script('làm A', out('A'))
  const card = await parkR1('làm A')
  // Mô phỏng: người đã bấm (ghi DB, lượt sang waiting) nhưng runtime chết trước khi mở lượt tiếp nối.
  const step = await h.db.transaction(async (tx) => { await settleParked(tx, { id: card.id, verdict: 'allow', source: 'user', decidedBy: 'u1' }); return advanceParkedRun(tx, 'r1') })
  expect(step).toBe('resume')
  await h.kill(); await h.start()
  await waitDone('r1')
  expect(h.lines('out.txt')).toBe(1)
}, 120_000)

test('giết ngay sau khi quyền đã tiêu: không bao giờ chạy hai lần, lượt failed "Không rõ…"', async () => {
  script('làm chậm', `${out('A')}; sleep 60`)
  const card = await parkR1('làm chậm')
  await h.send('answer', { cardId: card.id, decision: 'once' })
  await vi.waitFor(() => expect(h.lines('out.txt')).toBe(1), { timeout: 30_000, interval: 50 })
  await h.kill(); await h.start()
  await vi.waitFor(async () => expect((await run('r1')).status).toBe('failed'), { timeout: 20_000, interval: 100 })
  expect(((await run('r1')).error as { message: string }).message).toBe(UNKNOWN_AFTER_APPROVAL)
  await new Promise((r) => setTimeout(r, 4_000))
  expect(h.lines('out.txt')).toBe(1)
}, 120_000)

test('hai thẻ trong một lượt, duyệt một từ chối một: chỉ nối lại sau thẻ thứ hai, chỉ thao tác được duyệt chạy', async () => {
  script('làm A', out('A'))
  const card = await parkR1('làm A')
  // Thẻ thứ hai của cùng lượt (tool chạy lần lượt nên không có hai thẻ chờ cùng lúc ở runner thật): ghi thẳng như lúc đỗ.
  const { id: second } = await recordDecision(h.db as never, h.master, { spaceId: 's1', botId: 'b1', runId: 'r1', toolCallId: 'thu-hai', tool: 'shell', summary: 'việc B', verdict: 'ask', source: 'mode', actionHash: 'x2', resumable: true })
  await h.db.update(schema.approvalDecision).set({ parkedAt: new Date() }).where(eq(schema.approvalDecision.id, second))
  await h.send('answer', { cardId: card.id, decision: 'once' })
  await new Promise((r) => setTimeout(r, 1_500))
  expect(resumedCalls()).toBe(0)
  expect((await run('r1')).status).toBe('parked')
  await h.send('answer', { cardId: second, decision: 'deny' })
  await waitDone('r1')
  expect(resumedCalls()).toBe(1)
  expect(h.lines('out.txt')).toBe(1)
}, 120_000)

test('từ chối hết: không gọi model, lượt cancelled, lượt sau có ghi chú', async () => {
  script('làm A', out('A'))
  const card = await parkR1('làm A')
  const calls = h.modelCalls()
  await h.send('answer', { cardId: card.id, decision: 'deny' })
  await vi.waitFor(async () => expect((await run('r1')).status).toBe('cancelled'), { timeout: 20_000, interval: 100 })
  expect(h.modelCalls()).toBe(calls)
  expect(await h.cardAt(card.messageId)).toMatchObject({ state: 'denied' })
  await h.send('prompt', { runId: 'r2', text: 'chào' })
  await waitDone('r2')
  expect(JSON.stringify(h.mock.requests.at(-1)?.messages)).toContain(parkedClosedNote(['shell']).slice(0, 40))
  expect(h.lines('out.txt')).toBe(0)
}, 120_000)

test('đã từ chối mà runtime chết trước khi kịp đổi thẻ: mở lại thẻ hiện đúng "đã từ chối", không phải "đã huỷ"', async () => {
  script('làm A', out('A'))
  const card = await parkR1('làm A')
  await h.kill()
  await h.db.update(schema.approvalDecision).set({ verdict: 'deny', source: 'user', decidedBy: 'u1', decidedAt: new Date() }).where(eq(schema.approvalDecision.runId, 'r1'))
  await h.db.update(schema.run).set({ status: 'cancelled', endedAt: new Date() }).where(eq(schema.run.id, 'r1'))
  await h.start()
  await vi.waitFor(async () => expect((await h.cardAt(card.messageId))?.state).not.toBe('waiting'), { timeout: 20_000, interval: 100 })
  expect(await h.cardAt(card.messageId)).toMatchObject({ state: 'denied', decidedBy: 'u1' })
}, 120_000)

test('model gọi lại với tham số khác: thẻ mới, không chạy gì', async () => {
  script('làm A', out('A'), out('B'))
  const card = await parkR1('làm A')
  await h.send('answer', { cardId: card.id, decision: 'once' })
  const again = await h.waitCard('shell')
  expect(again.id).not.toBe(card.id)
  expect(h.lines('out.txt')).toBe(0)
  expect((await run('r1')).status).toBe('running')
}, 120_000)

test('tin mới khi thẻ đỗ: thẻ cancelled, lượt đỗ đóng, tin mới chạy ngay', async () => {
  script('làm A', out('A'))
  const card = await parkR1('làm A')
  await h.send('prompt', { runId: 'r2', text: 'chào' })
  await waitDone('r2')
  expect(await h.cardAt(card.messageId)).toMatchObject({ state: 'cancelled' })
  expect((await run('r1')).status).toBe('cancelled')
  expect(h.lines('out.txt')).toBe(0)
}, 120_000)

test('người không có quyền duyệt: bị từ chối, thẻ và lượt còn nguyên', async () => {
  script('làm A', out('A'))
  const card = await parkR1('làm A')
  await h.db.insert(schema.user).values({ id: 'u2', name: 'U2', email: 'u2@x.vn' })
  await expect(h.send('answer', { cardId: card.id, decision: 'once', userId: 'u2' })).rejects.toThrow('không có quyền duyệt')
  expect(await h.cardAt(card.messageId)).toMatchObject({ state: 'waiting', parked: true })
  expect((await run('r1')).status).toBe('parked')
  expect(h.lines('out.txt')).toBe(0)
}, 120_000)

test('duyệt sau nhiều giờ: lượt nối lại có giờ mới, không bị coi là quá giờ', async () => {
  script('làm A', out('A'))
  const card = await parkR1('làm A')
  await h.db.update(schema.run).set({ startedAt: new Date(Date.now() - 3 * 60 * 60_000) }).where(eq(schema.run.id, 'r1'))
  const at = Date.now()
  await h.send('answer', { cardId: card.id, decision: 'once' })
  await waitDone('r1')
  expect((await run('r1')).startedAt!.getTime()).toBeGreaterThan(at - 1_000)
}, 120_000)

test('tin mới khi lượt đỗ còn một quyền đã duyệt chưa dùng: lượt đóng hẳn, không tự nối lại', async () => {
  // Bot gọi lại sai tham số nên có thẻ thứ hai; runtime chết lần nữa: lượt đỗ với một quyền chưa dùng và một thẻ chờ.
  script('làm A', out('A'), out('B'))
  const card = await parkR1('làm A')
  await h.send('answer', { cardId: card.id, decision: 'once' })
  const again = await h.waitCard('shell')
  await h.kill(); await h.start()
  await vi.waitFor(async () => expect((await run('r1')).status).toBe('parked'), { timeout: 20_000, interval: 100 })
  const resumed = resumedCalls()
  await h.send('prompt', { runId: 'r2', text: 'chào' })
  await waitDone('r2')
  await new Promise((r) => setTimeout(r, 2_000))
  expect((await run('r1')).status).toBe('cancelled')
  expect(await h.cardAt(again.messageId)).toMatchObject({ state: 'cancelled' })
  expect(resumedCalls()).toBe(resumed)
  expect(h.lines('out.txt')).toBe(0)
}, 120_000)

test('runner chết sau khi duyệt mà bot chưa kịp gọi lại, runtime vẫn sống: tự nối lại, chạy đúng một lần', async () => {
  const cmd = out('A').replaceAll('${DIR}', h.dir)
  h.mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText === 'làm A', reply: { toolCall: { name: 'shell', args: { command: cmd } } } })
  h.mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.includes(RESUMED), delayMs: 4_000, reply: { toolCall: { name: 'shell', args: { command: cmd } } } })
  const card = await parkR1('làm A')
  await h.send('answer', { cardId: card.id, decision: 'once' })
  await vi.waitFor(() => expect(resumedCalls()).toBe(1), { timeout: 20_000, interval: 50 })
  await h.send('drop')
  await waitDone('r1')
  expect(h.lines('out.txt')).toBe(1)
}, 120_000)

test('giết runtime sau khi duyệt mà bot chưa kịp gọi lại: câu nối lại lần hai vẫn nói rõ thao tác đã duyệt', async () => {
  const cmd = out('A').replaceAll('${DIR}', h.dir)
  h.mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText === 'làm A', reply: { toolCall: { name: 'shell', args: { command: cmd } } } })
  h.mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.includes(RESUMED), delayMs: 4_000, reply: { toolCall: { name: 'shell', args: { command: cmd } } } })
  const card = await parkR1('làm A')
  await h.send('answer', { cardId: card.id, decision: 'once' })
  await vi.waitFor(() => expect(resumedCalls()).toBe(1), { timeout: 20_000, interval: 50 })
  await h.kill(); await h.start()
  await waitDone('r1')
  const texts = h.mock.requests.filter((r) => r.lastRole === 'user' && r.lastUserText.includes(RESUMED)).map((r) => r.lastUserText)
  expect(texts.length).toBeGreaterThanOrEqual(2)
  for (const t of texts) expect(t).toContain('không rõ kết quả: shell.')
  expect(h.lines('out.txt')).toBe(1)
}, 120_000)

test('từ chối hết rồi runtime khởi động lại trước lượt sau: ghi chú không mất', async () => {
  script('làm A', out('A'))
  const card = await parkR1('làm A')
  await h.send('answer', { cardId: card.id, decision: 'deny' })
  await vi.waitFor(async () => expect((await run('r1')).status).toBe('cancelled'), { timeout: 20_000, interval: 100 })
  await h.kill(); await h.start()
  await h.send('prompt', { runId: 'r2', text: 'chào' })
  await waitDone('r2')
  expect(JSON.stringify(h.mock.requests.at(-1)?.messages)).toContain(parkedClosedNote(['shell']).slice(0, 40))
}, 120_000)

test('đổi model khi lượt đang chờ thẻ: lượt đỗ trước khi runner tắt, duyệt xong chạy đúng một lần', async () => {
  script('làm A', out('A'))
  await h.send('prompt', { runId: 'r1', text: 'làm A' })
  const card = await h.waitCard('shell')
  await h.send('models')
  expect((await run('r1')).status).toBe('parked')
  expect(await h.cardAt(card.messageId)).toMatchObject({ state: 'waiting', parked: true })
  expect(h.lines('out.txt')).toBe(0)
  await h.send('answer', { cardId: card.id, decision: 'once' })
  await waitDone('r1')
  expect(h.lines('out.txt')).toBe(1)
}, 120_000)

test('đổi model hai lần khi lượt đã duyệt đang chạy tiếp mà bot chưa kịp gọi lại: tự nối lại không cần khởi động lại, chạy đúng một lần', async () => {
  const cmd = out('A').replaceAll('${DIR}', h.dir)
  h.mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText === 'làm A', reply: { toolCall: { name: 'shell', args: { command: cmd } } } })
  h.mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.includes(RESUMED), delayMs: 4_000, reply: { toolCall: { name: 'shell', args: { command: cmd } } } })
  const card = await parkR1('làm A')
  await h.send('answer', { cardId: card.id, decision: 'once' })
  for (const n of [1, 2]) {
    await vi.waitFor(() => expect(resumedCalls()).toBe(n), { timeout: 20_000, interval: 50 })
    await h.send('models')
  }
  await waitDone('r1')
  expect(h.lines('out.txt')).toBe(1)
  expect((await decisions('r1')).filter((d) => d.appliedAt)).toHaveLength(1)
}, 120_000)

test('đổi model khi lượt đã duyệt đang chạy tiếp và phiên còn lượt trong hàng: lượt đã duyệt chạy trước, lượt kia chạy sau, mỗi lượt một lần', async () => {
  const cmd = out('A').replaceAll('${DIR}', h.dir)
  h.mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText === 'làm A', reply: { toolCall: { name: 'shell', args: { command: cmd } } } })
  h.mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.includes(RESUMED), delayMs: 4_000, reply: { toolCall: { name: 'shell', args: { command: cmd } } } })
  const card = await parkR1('làm A')
  await h.send('answer', { cardId: card.id, decision: 'once' })
  await vi.waitFor(() => expect(resumedCalls()).toBe(1), { timeout: 20_000, interval: 50 })
  await h.send('send', { runId: 'r2', text: 'việc sau', mode: 'queue' })
  await h.send('models')
  await waitDone('r1'); await waitDone('r2')
  const asked = h.mock.requests.filter((r) => r.lastRole === 'user').map((r) => (r.lastUserText.includes(RESUMED) ? 'nối lại' : r.lastUserText))
  expect(asked.slice(-2)).toEqual(['nối lại', 'việc sau'])
  expect(asked.filter((x) => x === 'việc sau')).toHaveLength(1)
  expect(h.lines('out.txt')).toBe(1)
}, 120_000)

/** Lượt r1 đã duyệt đang chạy tiếp, bot chưa kịp gọi lại thao tác. */
async function resumedR1() {
  const cmd = out('A').replaceAll('${DIR}', h.dir)
  h.mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText === 'làm A', reply: { toolCall: { name: 'shell', args: { command: cmd } } } })
  h.mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.includes('Đã duyệt'), delayMs: 4_000, reply: { toolCall: { name: 'shell', args: { command: cmd } } } })
  const card = await parkR1('làm A')
  await h.send('answer', { cardId: card.id, decision: 'once' })
  await vi.waitFor(() => expect(resumedCalls()).toBe(1), { timeout: 20_000, interval: 50 })
}

test.each([['tắt để đổi model', 'models'], ['mất kết nối', 'drop']])('nhắn chen đúng lúc runner %s: tin tới bot một lần, quyền đã duyệt bị bỏ, thao tác không chạy', async (_name, cut) => {
  await resumedR1()
  await h.send('steer', { runId: 'r1', text: 'thôi đừng làm nữa', cut })
  const got = () => h.mock.requests.filter((r) => r.lastRole === 'user' && r.lastUserText.includes('thôi đừng làm nữa'))
  await vi.waitFor(() => expect(got()).toHaveLength(1), { timeout: 20_000, interval: 50 })
  await waitDone('r1')
  await new Promise((r) => setTimeout(r, 5_000))
  expect(got()).toHaveLength(1)
  expect(got()[0]!.lastUserText).toContain('chưa hề chạy')
  expect(resumedCalls()).toBe(1)
  expect(h.lines('out.txt')).toBe(0)
  expect((await decisions('r1')).map((d) => [d.verdict, d.source, d.appliedAt])).toEqual([['deny', 'cancelled', null]])
}, 120_000)

test('nhắn chen lúc runner tắt rồi runtime chết trước khi tin tới bot: khởi động lại tin vẫn tới, thao tác không chạy', async () => {
  await resumedR1()
  await h.send('steer', { runId: 'r1', text: 'thôi đừng làm nữa', cut: 'models' })
  await vi.waitFor(async () => expect((await decisions('r1'))[0]!.verdict).toBe('deny'), { timeout: 5_000, interval: 5 })
  await h.kill(); await h.start()
  await waitDone('r1')
  expect(h.mock.requests.filter((r) => r.lastRole === 'user' && r.lastUserText.includes('thôi đừng làm nữa'))).toHaveLength(1)
  expect(h.lines('out.txt')).toBe(0)
}, 120_000)

const userTexts = () => h.mock.requests.filter((r) => r.lastRole === 'user').map((r) => r.lastUserText)

test('nhắn chen khi lượt đã duyệt vừa rời hàng, runner mới đang mở: bot nhận tin, không nhận lại lời "đã duyệt"', async () => {
  await resumedR1()
  await h.send('steer', { runId: 'r1', text: 'thôi đừng làm nữa', cut: 'starting' })
  await waitDone('r1')
  await new Promise((r) => setTimeout(r, 3_000))
  const got = userTexts().filter((t) => t.includes('thôi đừng làm nữa'))
  expect(got).toHaveLength(1)
  expect(got[0]).toContain('chưa hề chạy')
  expect(resumedCalls()).toBe(1)
  expect(h.lines('out.txt')).toBe(0)
}, 120_000)

test('nhắn chen khi runner vẫn tốt: quyền chưa dùng bị bỏ ngay, bot đọc tin xong thì bản giữ ở DB được xoá khi lượt còn chạy', async () => {
  await resumedR1()
  h.mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.includes('thôi đừng làm nữa'), delayMs: 4_000, reply: { text: 'dừng rồi' } })
  await h.send('steer', { runId: 'r1', text: 'thôi đừng làm nữa', cut: 'none' })
  const saved = () => h.db.select().from(schema.runPrompt)
  await vi.waitFor(async () => expect(await saved()).toHaveLength(1), { timeout: 3_000, interval: 10 })
  // Bot đang nghĩ dở nên gọi lại thao tác trước khi thấy tin: quyền đã bỏ thì phải hỏi lại.
  await vi.waitFor(() => expect(h.cards()).toHaveLength(1), { timeout: 20_000, interval: 50 })
  await h.send('answer', { cardId: h.cards()[0]!.id, decision: 'deny' })
  await vi.waitFor(() => expect(userTexts().filter((t) => t.includes('thôi đừng làm nữa'))).toHaveLength(1), { timeout: 20_000, interval: 50 })
  await vi.waitFor(async () => expect(await saved()).toHaveLength(0), { timeout: 2_000, interval: 50 })
  expect((await run('r1')).status).toBe('running')
  await waitDone('r1')
  expect(h.lines('out.txt')).toBe(0)
}, 120_000)

test('nhắn chen khi lượt từng đỗ được con đánh thức chạy tiếp: tin vẫn tới bot', async () => {
  const cmd = out('A').replaceAll('${DIR}', h.dir)
  const last = (r: { messages: unknown[] }) => JSON.stringify(r.messages.at(-1))
  // Cha đang viết tổng kết sau khi con báo về: lượt chạy trong runner mà supervisor không có mục lượt.
  h.mock.script({ when: (r) => r.lastRole !== 'tool' && /subagent|child/i.test(last(r)) && JSON.stringify(r.messages).includes('KẾT QUẢ CON'), pauseAfterFirstChunkMs: 6_000, reply: { text: 'con đã báo về, đang viết tổng kết thật dài cho người dùng' } })
  h.mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.includes('VIỆC CON'), delayMs: 2_500, reply: { text: 'KẾT QUẢ CON' } })
  h.mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText === 'làm A', reply: { toolCall: { name: 'shell', args: { command: cmd } } } })
  h.mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.includes(RESUMED), reply: { toolCall: { name: 'subagent', args: { description: 'VIỆC CON', prompt: 'VIỆC CON' } } } })
  const card = await parkR1('làm A')
  await h.send('answer', { cardId: card.id, decision: 'once' })
  await vi.waitFor(() => expect(h.mock.requests.some((r) => JSON.stringify(r.messages).includes('KẾT QUẢ CON'))).toBe(true), { timeout: 25_000, interval: 50 })
  await new Promise((r) => setTimeout(r, 1_000))
  await h.send('steer', { runId: 'r1', text: 'thôi đừng làm nữa', cut: 'none' })
  await vi.waitFor(() => expect(userTexts().filter((t) => t.includes('thôi đừng làm nữa'))).toHaveLength(1), { timeout: 15_000, interval: 50 })
  await waitDone('r1')
  expect(h.lines('out.txt')).toBe(0)
}, 120_000)

test.each(['5', '40', '1500'])('nhắn chen rồi %s ms sau runner mới tắt, bot chưa kịp đọc: tin vẫn tới một lần, thao tác không chạy', async (ms) => {
  await resumedR1()
  await h.send('steer', { runId: 'r1', text: 'thôi đừng làm nữa', cut: 'after', ms })
  await waitDone('r1')
  await new Promise((r) => setTimeout(r, 3_000))
  expect(userTexts().filter((t) => t.includes('thôi đừng làm nữa'))).toHaveLength(1)
  expect(resumedCalls()).toBe(1)
  expect(h.lines('out.txt')).toBe(0)
}, 120_000)

test('nhắn chen khi runner cứ chết ngay lúc nhận lời gửi: thử lại hữu hạn rồi báo lỗi, thao tác không chạy', async () => {
  await resumedR1()
  await h.send('steer', { runId: 'r1', text: 'thôi đừng làm nữa', cut: 'loop' })
  await waitDone('r1', 'failed')
  expect(h.lines('out.txt')).toBe(0)
}, 120_000)

test('nhắn chen hai tin liền lúc runner tắt: đủ cả hai, đúng thứ tự, mỗi tin một lần', async () => {
  await resumedR1()
  await h.send('steer', { runId: 'r1', text: 'tin một', then: 'tin hai', cut: 'models' })
  await waitDone('r1')
  await new Promise((r) => setTimeout(r, 3_000))
  const all = userTexts().join('\n')
  expect(all.split('tin một')).toHaveLength(2)
  expect(all.split('tin hai')).toHaveLength(2)
  expect(all.indexOf('tin một')).toBeLessThan(all.indexOf('tin hai'))
  expect(resumedCalls()).toBe(1)
  expect(h.lines('out.txt')).toBe(0)
}, 120_000)

test('nhắn chen rồi runtime chết khi runner còn đang tắt: khởi động lại tin vẫn tới, thao tác không chạy', async () => {
  await resumedR1()
  void h.send('steer', { runId: 'r1', text: 'thôi đừng làm nữa', cut: 'die' }).catch(() => {})
  await new Promise((r) => setTimeout(r, 1_000))
  await h.kill(); await h.start()
  await waitDone('r1')
  expect(userTexts().filter((t) => t.includes('thôi đừng làm nữa'))).toHaveLength(1)
  expect(resumedCalls()).toBe(1)
  expect(h.lines('out.txt')).toBe(0)
}, 120_000)

test('nhắn chen vào lượt đang đứng ở thẻ lúc runner tắt, rồi nhắn tiếp tin thường: cả hai tin tới bot, thẻ bị đóng', async () => {
  const cmd = out('A').replaceAll('${DIR}', h.dir)
  h.mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText === 'làm A', reply: { toolCall: { name: 'shell', args: { command: cmd } } } })
  await h.send('prompt', { runId: 'r1', text: 'làm A' })
  await h.waitCard('shell')
  await h.send('steer', { runId: 'r1', text: 'tin một', next: 'tin hai', cut: 'models' })
  await waitDone('r1'); await waitDone('r2')
  const all = userTexts().join('\n')
  expect(all.split('tin một')).toHaveLength(2)
  expect(all.split('tin hai')).toHaveLength(2)
  expect(h.lines('out.txt')).toBe(0)
  expect((await decisions('r1')).map((d) => [d.verdict, d.source])).toEqual([['deny', 'cancelled']])
}, 120_000)

test.each([['chết đột ngột', 'kill'], ['tắt êm', 'terminate']] as const)('bấm Dừng rồi runtime %s trước khi dừng xong: khởi động lại lượt là đã huỷ, không tự chạy', async (_name, how) => {
  await resumedR1()
  await h.send('stop')
  await h[how](); await h.start()
  await waitDone('r1', 'cancelled')
  await new Promise((r) => setTimeout(r, 6_000))
  expect((await run('r1')).status).toBe('cancelled')
  expect(resumedCalls()).toBe(1)
  expect(h.lines('out.txt')).toBe(0)
}, 120_000)

/** Chữ bot đã đăng vào chat (bỏ thẻ). */
async function botTexts() {
  const rows = await h.db.select({ id: schema.message.id }).from(schema.message).where(eq(schema.message.role, 'bot'))
  const msgs = await Promise.all(rows.map((r) => h.db.transaction((tx) => readMessage(tx, h.master, r.id))))
  return msgs.flatMap((m) => m?.blocks.flatMap((b) => (b.type === 'text' ? [b.text] : [])) ?? [])
}

test('routine "chỉ báo khi có gì mới" đỗ rồi nối lại: không có gì mới thì vẫn không đăng gì', async () => {
  const cmd = `echo A >> ${join(h.dir, 'out.txt')}`
  const skipped = (r: { messages: unknown }) => JSON.stringify(r.messages).includes('"name":"routine_skip"')
  h.mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.startsWith('[Routine "'), reply: { toolCall: { name: 'shell', args: { command: cmd } } } })
  h.mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.includes(RESUMED), reply: { text: 'Đang xem lại.', toolCall: { name: 'shell', args: { command: cmd } } } })
  h.mock.script({ when: (r) => r.lastRole === 'tool' && r.lastUserText.includes(RESUMED) && !skipped(r), reply: { toolCall: { name: 'routine_skip', args: {} } } })
  const routine = await h.db.transaction((tx) => createRoutine(tx, h.master, { spaceId: 's1', botId: 'b1', name: 'Xem tin', instruction: 'Xem tin mới', trigger: { kind: 'schedule', every: 'day', at: '07:00' }, notify: 'when_new', createdBy: 'user:u1', now: new Date() }))
  await h.send('routine', { routineId: routine.id })
  const card = await h.waitCard('shell')
  await h.kill(); await h.start()
  const [first] = await runs()
  const runId = first!.id
  await vi.waitFor(async () => expect((await run(runId)).status).toBe('parked'), { timeout: 20_000, interval: 100 })
  await h.send('answer', { cardId: card.id, decision: 'once' })
  await waitDone(runId)
  expect(h.lines('out.txt')).toBe(1)
  expect((await run(runId)).skipped).toBe(true)
  expect(await botTexts()).toEqual([])
}, 120_000)

test('routine chờ sau thẻ duyệt quá 10 phút: thẻ được đỗ để routine chạy, duyệt sau đó lệnh vẫn chạy đúng một lần', async () => {
  const cmd = `echo A >> ${join(h.dir, 'out.txt')}`
  h.mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.includes('ghi giúp'), reply: { toolCall: { name: 'shell', args: { command: cmd } } } })
  h.mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.startsWith('[Routine "'), reply: { text: 'Routine xong.' } })
  h.mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.includes(RESUMED), reply: { toolCall: { name: 'shell', args: { command: cmd } } } })
  h.mock.script({ when: (r) => r.lastRole === 'tool' && r.lastUserText.includes(RESUMED), reply: { text: 'Đã ghi.' } })
  await h.send('prompt', { runId: 'r-the', text: 'ghi giúp' })
  const card = await h.waitCard('shell')
  const routine = await h.db.transaction((tx) => createRoutine(tx, h.master, { spaceId: 's1', botId: 'b1', name: 'Xem tin', instruction: 'Xem tin mới', trigger: { kind: 'schedule', every: 'day', at: '07:00' }, notify: 'always', createdBy: 'user:u1', now: new Date() }))
  await h.send('routine', { routineId: routine.id })
  const routineRunId = (await runs()).find((r) => r.id !== 'r-the')!.id
  await h.send('sweep', { minutes: '9' })
  expect((await run('r-the')).status).toBe('running')
  expect((await run(routineRunId)).status).toBe('waiting')
  await h.send('sweep', { minutes: '11' })
  await waitDone(routineRunId)
  expect((await run('r-the')).status).toBe('parked')
  expect(h.lines('out.txt')).toBe(0)
  await h.send('answer', { cardId: card.id, decision: 'once' })
  await waitDone('r-the')
  expect(h.lines('out.txt')).toBe(1)
}, 120_000)

