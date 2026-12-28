import { readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { listEvents, schema } from '@aris/db'
import { groupSession, privateSession } from '../src/session-key.ts'
import { Supervisor } from '../src/supervisor.ts'
import { said, startGroupHarness } from './helpers/group-harness.ts'

let h: Awaited<ReturnType<typeof startGroupHarness>>
beforeAll(async () => { h = await startGroupHarness() })
afterAll(async () => { await h.close() })

/** Tên thư mục session dsh trong dataDir. dsh mã hoá `~` thành `~007E` và `#` thành `~0023` trong tên thư mục. */
function sessionDirs(root: string): string[] {
  const out: string[] = []
  const walk = (dir: string, depth: number) => {
    if (depth > 8) return
    for (const name of readdirSync(dir)) {
      const p = join(dir, name)
      if (!statSync(p).isDirectory()) continue
      if (name.startsWith('bot-')) out.push(name); else walk(p, depth + 1)
    }
  }
  walk(root, 0)
  return out
}
const encoded = (botId: string, threadId: string, segment: number) => `bot-${botId}~007E${threadId}~0023${segment}`
const events = (thread: string) => h.db.transaction((tx) => listEvents(tx, h.master, { threadId: thread, afterSeq: 0 }))
const eventsOf = async (thread: string, runId: string) => (await events(thread)).filter((e) => (e.event as { runId?: string }).runId === runId).map((e) => e.event.type)

test('phiên nhóm xong trong lúc phiên riêng đang chờ model, tin đúng thread', async () => {
  h.mock.script({ when: said('riêng chậm'), delayMs: 6000, reply: { text: 'TRA-LOI-RIENG' } })
  h.mock.script({ when: said('nhóm nhanh'), reply: { text: 'TRA-LOI-NHOM' } })
  const p = await h.priv('b1', 'riêng chậm')
  await h.until(() => h.mock.requests.some((r) => r.lastUserText === 'riêng chậm'))
  const g = await h.grp('b1', 'nhóm nhanh')
  await h.done(g)
  expect(await h.statusOf(p)).toBe('running')
  await h.done(p)
  const inPriv = JSON.stringify(await h.msgs('th-b1')), inGrp = JSON.stringify(await h.msgs(h.threadId))
  expect(inGrp).toContain('TRA-LOI-NHOM')
  expect(inGrp).not.toContain('TRA-LOI-RIENG')
  expect(inPriv).toContain('TRA-LOI-RIENG')
  expect(inPriv).not.toContain('TRA-LOI-NHOM')
})

test('Dừng phiên nhóm không huỷ phiên riêng', async () => {
  h.mock.script({ when: said('riêng dừng'), delayMs: 5000, reply: { text: 'xong riêng' } })
  h.mock.script({ when: said('nhóm dừng'), delayMs: 30000, reply: { text: 'không tới' } })
  const p = await h.priv('b1', 'riêng dừng')
  const g = await h.grp('b1', 'nhóm dừng')
  await h.until(() => h.mock.requests.some((r) => r.lastUserText === 'nhóm dừng'))
  await h.rt.supervisor.cancel(groupSession('b1', h.threadId), { stop: true })
  await h.until(async () => (await h.statusOf(g)) === 'cancelled')
  await h.done(p)
})

test('đổi chỉ dẫn đến cả hai phiên', async () => {
  h.mock.script({ when: said('a1'), reply: { text: 'ok' } })
  h.mock.script({ when: said('a2'), reply: { text: 'ok' } })
  await h.done(await h.priv('b1', 'a1'))
  await h.done(await h.grp('b1', 'a2'))
  await h.db.update(schema.bot).set({ instructions: 'CHI-DAN-MOI' }).where(eq(schema.bot.id, 'b1'))
  await h.rt.supervisor.botUpdated('b1')
  h.mock.script({ when: said('b1'), reply: { text: 'ok' } })
  h.mock.script({ when: said('b2'), reply: { text: 'ok' } })
  await h.done(await h.priv('b1', 'b1'))
  await h.done(await h.grp('b1', 'b2'))
  const sysOf = (text: string) => JSON.stringify(h.mock.requests.find((r) => r.lastUserText === text)?.messages)
  expect(sysOf('b1')).toContain('CHI-DAN-MOI')
  expect(sysOf('b2')).toContain('CHI-DAN-MOI')
})

test('lượt queue của phiên riêng không bị lượt đang chạy ở nhóm chặn', async () => {
  h.mock.script({ when: said('nhóm đang chạy'), delayMs: 8000, reply: { text: 'xong nhóm' } })
  h.mock.script({ when: said('routine riêng'), reply: { text: 'xong routine' } })
  const g = await h.grp('b1', 'nhóm đang chạy')
  await h.until(() => h.mock.requests.some((r) => r.lastUserText === 'nhóm đang chạy'))
  await h.db.insert(schema.run).values({ id: 'rq', orgId: 'o1', spaceId: 's1', threadId: 'th-b1', botId: 'b1', trigger: 'routine', status: 'waiting' })
  await h.rt.supervisor.prompt({ botId: privateSession('b1'), runId: 'rq', text: 'routine riêng', mode: 'queue' })
  await h.done('rq', 20_000)
  expect(await h.statusOf(g)).toBe('running')
  await h.done(g)
})

test('session nhóm mở theo segment của thành viên', async () => {
  await h.db.update(schema.groupMember).set({ segment: 4 }).where(eq(schema.groupMember.botId, 'b2'))
  h.mock.script({ when: said('c1'), reply: { text: 'ok' } })
  await h.done(await h.grp('b2', 'c1'))
  expect(h.rt.supervisor.waitingOf(privateSession('b2'))).toBe(0)
  const dirs = sessionDirs(h.dataDir)
  // Segment 4 của cặp (b2, nhóm) được mở thật; segment 1 của cặp này thì không.
  expect(dirs).toContain(encoded('b2', h.threadId, 4))
  expect(dirs).not.toContain(encoded('b2', h.threadId, 1))
})

test('phiên riêng vẫn mở session dsh dạng cũ bot-<id>#<n>', async () => {
  h.mock.script({ when: said('cũ'), reply: { text: 'ok' } })
  await h.done(await h.priv('b1', 'cũ'))
  // Khoá phiên riêng là chính id bot nên thư mục session không đổi: `#` được dsh mã hoá thành `~0023`.
  expect(sessionDirs(h.dataDir)).toContain('bot-b1~00231')
})

test('tin của mỗi phiên vào đúng thread của nó', async () => {
  h.mock.script({ when: said('riêng tin'), reply: { text: 'TIN-RIENG' } })
  h.mock.script({ when: said('nhóm tin'), reply: { text: 'TIN-NHOM' } })
  await h.done(await h.priv('b1', 'riêng tin'))
  await h.done(await h.grp('b1', 'nhóm tin'))
  const text = async (thread: string) => JSON.stringify(await h.msgs(thread))
  const inPriv = await text('th-b1'), inGrp = await text(h.threadId)
  expect(inPriv).toContain('TIN-RIENG')
  expect(inPriv).not.toContain('TIN-NHOM')
  expect(inGrp).toContain('TIN-NHOM')
  expect(inGrp).not.toContain('TIN-RIENG')
})

test('tin, thẻ và usage của phiên nhóm vào đúng chỗ', async () => {
  h.mock.script({ when: said('d1'), reply: { text: 'TIN-NHOM-D1' } })
  const g = await h.grp('b1', 'd1')
  await h.done(g)
  const inGroup = JSON.stringify(await h.msgs(h.threadId)), inPrivate = JSON.stringify(await h.msgs('th-b1'))
  expect(inGroup).toContain('TIN-NHOM-D1')
  expect(inPrivate).not.toContain('TIN-NHOM-D1')
  // Sự kiện của lượt (run.started, run.completed) cũng đi vào thread nhóm, không rơi vào thread riêng của bot.
  expect(await eventsOf(h.threadId, g)).toEqual(expect.arrayContaining(['run.started', 'run.completed']))
  expect(await eventsOf('th-b1', g)).toEqual([])
  const usage = await h.db.select().from(schema.usageRecord).where(eq(schema.usageRecord.runId, g))
  expect(usage.length).toBeGreaterThan(0)
  expect(usage.every((u) => u.botId === 'b1')).toBe(true)
  // Bộ nhớ đệm thread theo lượt được dọn khi lượt xong, không phình theo số lượt.
  const cache = (h.rt.projector as unknown as { ctxCache: Map<string, unknown> }).ctxCache
  await h.until(() => ![...cache.keys()].some((k) => k.startsWith('run:')))
})

test('xoay session phiên nhóm ghi vào thành viên, không đụng bot.segment', async () => {
  // Dùng b2: nối lại runner ở Task 9 mở lại b1, nếu b1 mang segment 7 thì lượt sau mở session khác và mất lịch sử.
  h.rt.projector.handle({ type: 'rotated', botId: groupSession('b2', h.threadId), segment: 7 })
  await h.until(async () => (await h.db.select().from(schema.groupMember).where(eq(schema.groupMember.botId, 'b2')))[0]?.segment === 7)
  const [b] = await h.db.select().from(schema.bot).where(eq(schema.bot.id, 'b2'))
  expect(b?.segment).toBe(1)
})

test('thẻ subagent mồ côi ở thread nhóm được đánh lỗi khi khởi động', async () => {
  const [r] = await h.db.insert(schema.run).values({ orgId: 'o1', spaceId: 's1', threadId: h.threadId, botId: 'b2', status: 'completed' }).returning()
  await h.rt.projector.postCard(groupSession('b2', h.threadId), r!.id, { kind: 'subagent', childId: 'c-mo-coi', task: 'x', state: 'running' })
  expect(await h.rt.projector.failStaleSubagentsOfAllBots()).toBeGreaterThan(0)
  const cards = (await h.msgs(h.threadId)).flatMap((m) => m.blocks).filter((b: any) => b.type === 'card' && b.card.childId === 'c-mo-coi')
  expect(cards[0]).toMatchObject({ card: { state: 'failed' } })
})

test('có lượt thì thread lấy từ lượt: nhầm khoá phiên cũng không đăng sai chỗ', async () => {
  const [gr] = await h.db.insert(schema.run).values({ orgId: 'o1', spaceId: 's1', threadId: h.threadId, botId: 'b1', status: 'completed' }).returning()
  const [pr] = await h.db.insert(schema.run).values({ orgId: 'o1', spaceId: 's1', threadId: 'th-b1', botId: 'b1', status: 'completed' }).returning()
  // Khoá phiên riêng cho lượt ở nhóm, và khoá phiên nhóm cho lượt riêng.
  await h.rt.projector.postCard(privateSession('b1'), gr!.id, { kind: 'subagent', childId: 'c-nham-1', task: 'x', state: 'done' })
  await h.rt.projector.postCard(groupSession('b1', h.threadId), pr!.id, { kind: 'subagent', childId: 'c-nham-2', task: 'x', state: 'done' })
  const has = async (thread: string, child: string) => JSON.stringify(await h.msgs(thread)).includes(child)
  expect(await has(h.threadId, 'c-nham-1')).toBe(true)
  expect(await has('th-b1', 'c-nham-1')).toBe(false)
  expect(await has('th-b1', 'c-nham-2')).toBe(true)
  expect(await has(h.threadId, 'c-nham-2')).toBe(false)
})

test('việc đang làm của bot đổi: báo ở thread riêng của bot thật, kể cả khi cầm khoá phiên nhóm', async () => {
  const count = async (thread: string) => (await events(thread)).filter((e) => e.event.type === 'open_work.changed').length
  const before = { priv: await count('th-b1'), grp: await count(h.threadId) }
  await h.rt.projector.openWorkChanged('b1')
  await h.rt.projector.openWorkChanged(groupSession('b1', h.threadId))
  expect(await count('th-b1')).toBe(before.priv + 2)
  expect(await count(h.threadId)).toBe(before.grp)
})

test('Dừng phiên riêng không huỷ phiên nhóm đang chạy', async () => {
  h.mock.script({ when: said('nhóm còn chạy'), delayMs: 5000, reply: { text: 'xong nhóm' } })
  h.mock.script({ when: said('riêng bị dừng'), delayMs: 30000, reply: { text: 'không tới' } })
  const g = await h.grp('b1', 'nhóm còn chạy')
  const p = await h.priv('b1', 'riêng bị dừng')
  await h.until(() => ['nhóm còn chạy', 'riêng bị dừng'].every((t) => h.mock.requests.some((r) => r.lastUserText === t)))
  await h.rt.supervisor.cancel(privateSession('b1'), { stop: true })
  await h.until(async () => (await h.statusOf(p)) === 'cancelled')
  await h.done(g)
})

test('sweep đánh lỗi đúng lượt nhóm quá giờ, phiên riêng đang chạy không bị đụng', async () => {
  h.mock.script({ when: said('riêng đang chạy'), delayMs: 4000, reply: { text: 'xong riêng' } })
  h.mock.script({ when: said('nhóm treo'), delayMs: 30000, reply: { text: 'không tới' } })
  const p = await h.priv('b1', 'riêng đang chạy')
  const g = await h.grp('b1', 'nhóm treo')
  await h.until(() => ['riêng đang chạy', 'nhóm treo'].every((t) => h.mock.requests.some((r) => r.lastUserText === t)))
  await h.until(async () => (await h.statusOf(p)) === 'running' && (await h.statusOf(g)) === 'running')
  await h.db.update(schema.run).set({ startedAt: new Date(Date.now() - 11 * 60_000) }).where(eq(schema.run.id, g))
  await h.rt.supervisor.sweep()
  expect(await h.statusOf(g)).toBe('failed')
  // Lỗi báo ở thread nhóm. Phiên riêng không bị huỷ nhầm, chạy hết lượt của nó.
  expect(await eventsOf(h.threadId, g)).toContain('run.failed')
  await h.until(async () => ['completed', 'cancelled', 'failed'].includes((await h.statusOf(p)) ?? ''), 20_000)
  expect(await h.statusOf(p)).toBe('completed')
})

test('runtime khởi động lại giữa lượt nhóm: lượt bị đánh lỗi ở thread nhóm, hàng lượt của phiên nhóm được xả, không sập', async () => {
  await h.db.insert(schema.run).values({ id: 'r-sot', orgId: 'o1', spaceId: 's1', threadId: h.threadId, botId: 'b1', status: 'running', startedAt: new Date() })
  const settled = vi.spyOn(Supervisor.prototype, 'settled')
  const rt2 = await h.restart()
  try {
    await h.until(async () => (await h.statusOf('r-sot')) === 'failed')
    await h.until(() => settled.mock.calls.some(([s]) => s === groupSession('b1', h.threadId)), 15_000)
    expect(await eventsOf(h.threadId, 'r-sot')).toContain('run.failed')
    expect(await eventsOf('th-b1', 'r-sot')).toEqual([])
  } finally { settled.mockRestore(); await rt2.close() }
})

test('giết runner giữa lượt nhóm: lượt thành failed, lượt sau nối lại đúng session nhóm', async () => {
  h.mock.script({ when: said('nhớ NHOM-TU-KHOA'), reply: { text: 'đã nhớ' } })
  await h.done(await h.grp('b1', 'nhớ NHOM-TU-KHOA'))
  h.mock.script({ when: said('giữa lượt'), delayMs: 30000, reply: { text: 'không tới' } })
  const g = await h.grp('b1', 'giữa lượt')
  await h.until(() => h.mock.requests.some((r) => r.lastUserText === 'giữa lượt'))
  const pid = h.rt.supervisor.runnerOf('s1')!.pid!
  process.kill(pid, 'SIGKILL')
  await h.until(async () => (await h.statusOf(g)) === 'failed')
  // Lượt lỗi báo ở thread nhóm, không rơi sang thread riêng của bot. Projector ghi trạng thái trước rồi mới phát sự kiện, nên chờ sự kiện thay vì đọc ngay.
  await h.until(async () => (await eventsOf(h.threadId, g)).includes('run.failed'))
  expect(await eventsOf('th-b1', g)).toEqual([])
  h.mock.script({ when: said('sau khi chết'), reply: { text: 'ok' } })
  await h.done(await h.grp('b1', 'sau khi chết'))
  // Lượt sau chạy trong runner mới, và session nhóm nối lại đúng chỗ: lịch sử trước khi runner chết vẫn còn.
  expect(h.rt.supervisor.runnerOf('s1')!.pid).not.toBe(pid)
  const req = h.mock.requests.find((r) => r.lastUserText === 'sau khi chết')
  expect(JSON.stringify(req?.messages)).toContain('NHOM-TU-KHOA')
  // Nối lại đúng thư mục session của cặp (b1, nhóm), không mở thêm một segment khác.
  const mine = sessionDirs(h.dataDir).filter((d) => d.startsWith(`bot-b1~007E${h.threadId}~0023`))
  expect(mine).toEqual([encoded('b1', h.threadId, 1)])
})

test('lịch sử phiên riêng không vào phiên nhóm và ngược lại', async () => {
  h.mock.script({ when: said('BI-MAT-RIENG-X'), reply: { text: 'ok' } })
  h.mock.script({ when: said('tin nhóm Y'), reply: { text: 'ok' } })
  h.mock.script({ when: said('riêng lần hai'), reply: { text: 'ok' } })
  await h.done(await h.priv('b2', 'BI-MAT-RIENG-X'))
  await h.done(await h.grp('b2', 'tin nhóm Y'))
  await h.done(await h.priv('b2', 'riêng lần hai'))
  const sent = (text: string) => JSON.stringify(h.mock.requests.find((r) => r.lastUserText === text)?.messages)
  // Phiên nhóm không thấy chuyện riêng.
  expect(sent('tin nhóm Y')).not.toContain('BI-MAT-RIENG-X')
  // Phiên riêng thì vẫn nhớ chuyện riêng của nó (so sánh có nghĩa), và không thấy chuyện nhóm.
  expect(sent('riêng lần hai')).toContain('BI-MAT-RIENG-X')
  expect(sent('riêng lần hai')).not.toContain('tin nhóm Y')
})

test('system và tool của phiên nhóm giống từng byte phiên riêng', async () => {
  h.mock.script({ when: said('so-rieng'), reply: { text: 'ok' } })
  h.mock.script({ when: said('so-nhom'), reply: { text: 'ok' } })
  await h.done(await h.priv('b1', 'so-rieng'))
  await h.done(await h.grp('b1', 'so-nhom'))
  const of = (text: string) => h.mock.requests.find((r) => r.lastUserText === text)!
  const sys = (r: ReturnType<typeof of>) => r.messages.filter((m) => m.role === 'system' || m.role === 'developer')
  const priv = of('so-rieng'), grp = of('so-nhom')
  // Không so hai thứ rỗng với nhau: phần đầu có đúng thứ phải có.
  expect(JSON.stringify(sys(grp))).toContain('CHI-DAN-')
  expect((grp.body.tools as unknown[]).length).toBeGreaterThan(0)
  // So chuỗi JSON, không so đối tượng đã parse: toEqual bỏ qua thứ tự khoá, mà cache tiền tố của nhà cung cấp so từng byte.
  expect(JSON.stringify(grp.body.tools)).toBe(JSON.stringify(priv.body.tools))
  expect(JSON.stringify(sys(grp))).toBe(JSON.stringify(sys(priv)))
})
