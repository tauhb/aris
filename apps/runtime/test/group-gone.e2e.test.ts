import { and, eq, isNull } from 'drizzle-orm'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { schema } from '@aris/db'
import { BATCH_WAIT_MS, BotMessages } from '../src/bots/messages.ts'
import type { PromptInput } from '../src/supervisor.ts'
import { startGroupHarness } from './helpers/group-harness.ts'

// Mỗi test một harness: test lưu trữ nhóm hay gỡ bot, không để trạng thái nhóm rò sang test sau.
let h: Awaited<ReturnType<typeof startGroupHarness>>
beforeEach(async () => { h = await startGroupHarness({ sweepMs: 3_600_000 }) })
afterEach(async () => { await h.close() })

const includes = (s: string) => (r: { lastRole?: string; lastUserText?: string }) => r.lastRole === 'user' && !!r.lastUserText?.includes(s)
const msg = (to: string, text: string) => ({ name: 'message_bot', args: { to, text } })
const resultRuns = async (botId: string) => (await h.runsOf(botId, h.threadId)).filter((r) => r.trigger === 'bot_message')

/** Lời giao đã xong và đã đóng: sweep và resume (đều lọc delivered_run_id NULL) không còn thấy nó. */
async function expectClosed(toRun: string, fromRunId: string) {
  const m = schema.botMessage
  // Kết quả ghi sau khi lượt nhận kết thúc, rồi mới đóng lời giao ở một lệnh riêng: chờ tới lúc đóng.
  await h.until(async () => { const [x] = await h.db.select().from(m).where(and(eq(m.toRunId, toRun), eq(m.kind, 'ask'))); return !!x?.finishedAt && !!x.deliveredRunId })
  const [ask] = await h.db.select().from(m).where(and(eq(m.toRunId, toRun), eq(m.kind, 'ask')))
  expect(ask!.deliveredRunId).toBe(fromRunId)
  expect(await h.db.select().from(m).where(and(eq(m.fromRunId, fromRunId), eq(m.kind, 'ask'), isNull(m.deliveredRunId)))).toEqual([])
}

/** Sweep như khi đã quá hạn chờ gom: lùi created_at của mọi lời giao quá BATCH_WAIT_MS rồi chạy sweep. */
async function sweepAged() {
  await h.db.update(schema.botMessage).set({ createdAt: new Date(Date.now() - BATCH_WAIT_MS - 60_000) })
  await h.rt.botMessages.sweep()
}

/** b1 giao việc chậm cho b2 trong nhóm; trả lúc lượt của b1 đã xong và lượt nhận của b2 đang chạy. */
async function askInFlight(job: string, delayMs: number) {
  h.mock.script({ when: includes(`NHỜ-GIAO-${job.length}`), reply: { toolCall: msg('Binh', job) } })
  h.mock.script({ when: includes(job), delayMs, reply: { text: `KQ-${job}` } })
  h.mock.script({ when: includes('Kết quả các việc bạn đã giao'), reply: { text: 'TỔNG-HỢP-KHÔNG-ĐƯỢC-CHẠY' } })
  const w = await h.wakeUser(`NHỜ-GIAO-${job.length}`, ['b1'])
  await h.done(w.runIds[0]!)
  const toRun = await h.untilAsked('b2', h.threadId)
  await h.until(async () => (await h.statusOf(toRun)) === 'running')
  return { fromRunId: w.runIds[0]!, toRun }
}

test('lưu trữ nhóm lúc việc giao còn dở: bot giao không có lượt kết quả, thư mục không bị tạo lại', async () => {
  const { toRun, fromRunId } = await askInFlight('VIỆC-LƯU-TRỮ', 5000)
  const before = h.mock.requests.length
  await h.db.update(schema.botGroup).set({ archivedAt: new Date() }).where(eq(schema.botGroup.threadId, h.threadId))
  // Như groups.archive của API: mọi thành viên chưa rời nằm trong removed.
  await h.rt.groups.changed({ threadId: h.threadId, removed: ['b1', 'b2'] })
  await h.until(async () => (await h.statusOf(toRun)) === 'cancelled')
  await h.rt.groups.dropping
  await new Promise((ok) => setTimeout(ok, 1500))
  await h.rt.groups.dropping
  expect((await resultRuns('b1')).filter((r) => r.status !== 'cancelled')).toEqual([])
  expect(h.mock.requests.slice(before).filter((r) => r.lastUserText?.includes('Kết quả các việc bạn đã giao'))).toEqual([])
  expect(h.groupDirs('b1', h.threadId)).toEqual([])
  expect(h.groupDirs('b2', h.threadId)).toEqual([])
  // Việc giao được đóng hẳn (đánh dấu đã giao về chính lượt gửi), sweep không quét lại và không giao lại.
  await expectClosed(toRun, fromRunId)
  await sweepAged()
  await new Promise((ok) => setTimeout(ok, 500))
  expect((await resultRuns('b1')).filter((r) => r.status !== 'cancelled')).toEqual([])
})

test('bot giao rời nhóm rồi được thêm lại: kết quả cũ không bị giao thành lượt mới khi sweep chạy', async () => {
  const { toRun, fromRunId } = await askInFlight('VIỆC-THÊM-LẠI', 2500)
  await h.removeMember(h.threadId, 'b1')
  await h.rt.groups.changed({ threadId: h.threadId, removed: ['b1'] })
  await h.done(toRun)
  await h.rt.groups.dropping
  await expectClosed(toRun, fromRunId)
  // Thêm lại như updateGroup: xoá removed_at.
  await h.db.update(schema.groupMember).set({ removedAt: null }).where(eq(schema.groupMember.botId, 'b1'))
  const before = h.mock.requests.length
  await sweepAged()
  await new Promise((ok) => setTimeout(ok, 1000))
  expect(await resultRuns('b1')).toEqual([])
  expect(h.mock.requests.slice(before).filter((r) => r.lastUserText?.includes('Kết quả các việc bạn đã giao'))).toEqual([])
})

test('bot giao rời nhóm lúc việc còn dở: không có dòng lỗi trong nhóm, bot rời không chạy lượt kết quả', async () => {
  const { toRun } = await askInFlight('VIỆC-RỜI', 2500)
  const before = h.mock.requests.length
  await h.removeMember(h.threadId, 'b1')
  await h.rt.groups.changed({ threadId: h.threadId, removed: ['b1'] })
  await h.done(toRun)
  await new Promise((ok) => setTimeout(ok, 1500))
  const all = JSON.stringify(await h.msgs(h.threadId))
  expect(all).toContain('KQ-VIỆC-RỜI')
  expect(all).not.toContain('không ở trong nhóm')
  // Dòng lỗi của nhóm vẽ từ sự kiện run.failed.
  const failed = await h.db.select().from(schema.event).where(and(eq(schema.event.threadId, h.threadId), eq(schema.event.type, 'run.failed')))
  expect(failed).toEqual([])
  expect((await resultRuns('b1')).filter((r) => r.status !== 'cancelled')).toEqual([])
  expect(h.mock.requests.slice(before).filter((r) => r.lastUserText?.includes('Kết quả các việc bạn đã giao'))).toEqual([])
})

test('bot rời nhóm đúng giữa lúc kiểm và lúc đọc tin: lượt huỷ êm, không ném lỗi thành run.failed', async () => {
  const prompts: PromptInput[] = []
  const projector = { onFinish() {}, postSystem: async () => '', postBotText: async () => {}, failRun: async () => { throw new Error('không được đánh lỗi') }, hasLiveSubagents: () => false, isCancelRequested: () => false }
  // Lần kiểm đầu còn thấy bot trong nhóm, ngay sau đó bot bị gỡ.
  let checks = 0
  const groups = { readInto: h.rt.groups.readInto.bind(h.rt.groups), cancelPendingRun: h.rt.groups.cancelPendingRun.bind(h.rt.groups), gone: async (t: string, b: string) => { if (!checks++) { await h.removeMember(t, b); return null } return h.rt.groups.gone(t, b) } }
  const bm = new BotMessages({ db: h.db, master: h.master, projector: projector as never, supervisor: { prompt: async (p: PromptInput) => { prompts.push(p) } } as never, groups, redact: async () => (t: string) => t })
  const [from] = await h.db.insert(schema.run).values({ orgId: 'o1', spaceId: 's1', threadId: h.threadId, botId: 'b1', status: 'completed' }).returning()
  await bm.nudge(from!.id, 'kiểm lại')
  await h.until(() => prompts.length === 1)
  await h.db.update(schema.run).set({ status: 'queued' }).where(eq(schema.run.id, prompts[0]!.runId))
  expect(await prompts[0]!.onStart!()).toBe('')
  expect(await h.statusOf(prompts[0]!.runId)).toBe('cancelled')
})

test('lượt nhóm đã vào hàng trước khi nhóm lưu trữ: tới lượt thì huỷ êm, không đọc nhóm, không có run.failed', async () => {
  const prompts: PromptInput[] = []
  const projector = { onFinish() {}, postSystem: async () => '', postBotText: async () => {}, failRun: async () => { throw new Error('không được đánh lỗi') }, hasLiveSubagents: () => false, isCancelRequested: () => false }
  const bm = new BotMessages({ db: h.db, master: h.master, projector: projector as never, supervisor: { prompt: async (p: PromptInput) => { prompts.push(p) } } as never, groups: h.rt.groups, redact: async () => (t: string) => t })
  const [from] = await h.db.insert(schema.run).values({ orgId: 'o1', spaceId: 's1', threadId: h.threadId, botId: 'b1', status: 'running' }).returning()
  await bm.send('b1', from!.id, { to: 'Binh', text: 'việc trước lưu trữ' }, `b1~${h.threadId}` as never)
  await h.until(() => prompts.length === 1)
  const seq = await h.readSeq('b2')
  await h.db.update(schema.botGroup).set({ archivedAt: new Date() }).where(eq(schema.botGroup.threadId, h.threadId))
  // drain đã đổi waiting→queued trước onStart.
  await h.db.update(schema.run).set({ status: 'queued' }).where(eq(schema.run.id, prompts[0]!.runId))
  expect(await prompts[0]!.onStart!()).toBe('')
  expect(await h.statusOf(prompts[0]!.runId)).toBe('cancelled')
  expect(await h.readSeq('b2')).toBe(seq)
  // Đường đọc nhóm cũng từ chối nhóm đã lưu trữ.
  await expect(h.rt.groups.readInto({ threadId: h.threadId, botId: 'b2', runId: prompts[0]!.runId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('tin người đánh thức bot rồi nhóm lưu trữ trước khi tới lượt: lượt bị huỷ, không chạy', async () => {
  const w = await h.seedWake('TIN-SAU-LƯU-TRỮ', ['b2'])
  await h.db.update(schema.botGroup).set({ archivedAt: new Date() }).where(eq(schema.botGroup.threadId, h.threadId))
  await h.rt.groups.wake({ threadId: h.threadId, seq: w.seq, wakes: [{ botId: 'b2', runId: w.runIds[0]!, mode: 'new' }] })
  await h.until(async () => (await h.statusOf(w.runIds[0]!)) === 'cancelled')
  await new Promise((ok) => setTimeout(ok, 300))
  expect(h.mock.requests.filter((r) => r.lastUserText?.includes('TIN-SAU-LƯU-TRỮ'))).toEqual([])
})

test('lái lượt đang chạy lúc nhóm vừa lưu trữ: bỏ qua êm, lượt không bị đánh lỗi', async () => {
  h.mock.script({ when: includes('ĐANG-CHẠY-LÁI'), delayMs: 3000, reply: { text: 'XONG-LÁI' } })
  const w = await h.wakeUser('ĐANG-CHẠY-LÁI', ['b2'])
  await h.until(async () => (await h.statusOf(w.runIds[0]!)) === 'running')
  await h.db.update(schema.botGroup).set({ archivedAt: new Date() }).where(eq(schema.botGroup.threadId, h.threadId))
  await h.steerUser('lái sau lưu trữ', 'b2', w.runIds[0]!)
  expect(await h.statusOf(w.runIds[0]!)).toBe('running')
  await h.done(w.runIds[0]!)
})

/** Như askInFlight nhưng lượt của b1 còn chạy (câu chốt sau lời gọi tool chậm): trả cả lượt gửi và lượt nhận đang chạy. */
async function askWhileSenderRuns(job: string, receiverDelayMs: number) {
  h.mock.script({ when: (r) => r.lastRole === 'tool' && JSON.stringify(r.messages).includes(`GỌI-${job.length}-CHẠY`), delayMs: 6000, reply: { text: 'B1-CHỐT' } })
  h.mock.script({ when: includes(`GỌI-${job.length}-CHẠY`), reply: { toolCall: msg('Binh', job) } })
  h.mock.script({ when: includes(job), delayMs: receiverDelayMs, reply: { text: `KQ-${job}` } })
  h.mock.script({ when: includes('Kết quả các việc bạn đã giao'), reply: { text: 'TỔNG-HỢP' } })
  const w = await h.wakeUser(`GỌI-${job.length}-CHẠY`, ['b1'])
  const toRun = await h.untilAsked('b2', h.threadId)
  await h.until(async () => (await h.statusOf(toRun)) === 'running')
  expect(await h.statusOf(w.runIds[0]!)).toBe('running')
  return { fromRunId: w.runIds[0]!, toRun }
}
const stoppedPrompts = (from: number) => h.mock.requests.slice(from).filter((r) => r.lastUserText?.includes('Người dùng đã dừng việc này'))

test('Dừng bot giao trong nhóm: bot nhận xong thì bot giao không bị đánh thức lại, kể cả sau sweep', async () => {
  const { fromRunId, toRun } = await askWhileSenderRuns('VIỆC-DỪNG-GIAO', 2500)
  const before = h.mock.requests.length
  await h.cancelRun(fromRunId)
  expect(await h.statusOf(fromRunId)).toBe('cancelled')
  await h.done(toRun)
  await expectClosed(toRun, fromRunId)
  await sweepAged()
  await new Promise((ok) => setTimeout(ok, 1000))
  expect(await resultRuns('b1')).toEqual([])
  expect(stoppedPrompts(before)).toEqual([])
})

test('Dừng cả nhóm lúc việc giao còn dở: sau đó không bot nào chạy lượt mới', async () => {
  const { fromRunId, toRun } = await askWhileSenderRuns('VIỆC-DỪNG-NHÓM', 5000)
  const before = h.mock.requests.length
  await h.rt.groups.stop({ threadId: h.threadId })
  await h.until(async () => (await h.statusOf(fromRunId)) === 'cancelled' && (await h.statusOf(toRun)) === 'cancelled')
  await expectClosed(toRun, fromRunId)
  await sweepAged()
  await new Promise((ok) => setTimeout(ok, 1000))
  const runs = await h.db.select().from(schema.run).where(eq(schema.run.threadId, h.threadId))
  expect(runs.filter((r) => r.id !== fromRunId && r.id !== toRun && r.status !== 'completed')).toEqual([])
  expect(runs.filter((r) => r.trigger === 'bot_message' && r.id !== toRun)).toEqual([])
  expect(stoppedPrompts(before)).toEqual([])
})

test('Dừng riêng bot nhận lúc bot giao còn chạy: bot giao vẫn nhận kết quả bị dừng như trước', async () => {
  const { fromRunId, toRun } = await askWhileSenderRuns('VIỆC-DỪNG-NHẬN', 8000)
  const before = h.mock.requests.length
  await h.cancelRun(toRun)
  await h.done(fromRunId)
  await h.until(() => stoppedPrompts(before).length === 1)
  const [res] = await resultRuns('b1')
  await h.done(res!.id)
})
