import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  accountingBot, bumpTurns, claimNights, costOfDay, createDb, dayRange, expireSuggestions, finishNight, routinesOfDay, runMigrations, runsOfDay,
  saveReport, saveSuggestions, schema, suggestionKey, suggestionMemory, touchNight, usableBotsOf, type Db,
} from '../src/index.ts'

let t: TestDatabase, sys: Db
const ends: Array<() => Promise<void>> = []
const HCM = 'Asia/Ho_Chi_Minh'

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); sys = s.db; ends.push(() => s.pool.end())
  await sys.insert(schema.user).values([
    { id: 'u1', name: 'U1', email: 'u1@x.vn' }, { id: 'u2', name: 'U2', email: 'u2@x.vn' }, { id: 'u3', name: 'U3', email: 'u3@x.vn' },
  ])
  await sys.insert(schema.organization).values([{ id: 'o1', name: 'O1', slug: 'o1' }, { id: 'o2', name: 'O2', slug: 'o2' }])
  await sys.insert(schema.member).values([
    { id: 'm1', organizationId: 'o1', userId: 'u1', role: 'member' },
    { id: 'm2', organizationId: 'o1', userId: 'u2', role: 'member' },
    { id: 'm3', organizationId: 'o2', userId: 'u3', role: 'member' },
  ])
  await sys.insert(schema.userProfile).values([
    { userId: 'u1', orgId: 'o1', timezone: HCM }, { userId: 'u2', orgId: 'o1', timezone: 'Asia/Tokyo' },
  ])
  await sys.insert(schema.orgPolicy).values({ orgId: 'o1', proactiveEnabled: true })
  await sys.insert(schema.orgPolicy).values({ orgId: 'o2', proactiveEnabled: false })
  await sys.insert(schema.space).values([
    { id: 's1', orgId: 'o1', name: 'Cá nhân u1', ownerId: 'u1', isPersonal: true },
    { id: 's2', orgId: 'o1', name: 'Nhóm', ownerId: 'u1' },
  ])
  await sys.insert(schema.spaceMember).values([
    { spaceId: 's1', userId: 'u1', orgId: 'o1' }, { spaceId: 's2', userId: 'u1', orgId: 'o1' }, { spaceId: 's2', userId: 'u2', orgId: 'o1' },
  ])
  await sys.insert(schema.bot).values([
    { id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Lan', createdAt: new Date('2026-01-01T00:00:00Z') },
    { id: 'b2', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Mai', createdAt: new Date('2026-02-01T00:00:00Z') },
    { id: 'b3', orgId: 'o1', spaceId: 's2', ownerId: 'u1', name: 'Nhóm bot' },
    { id: 'b4', orgId: 'o1', spaceId: 's2', ownerId: 'u1', name: 'Đã xoá', deletedAt: new Date() },
    { id: 'b5', orgId: 'o1', spaceId: 's2', ownerId: 'u1', name: 'Đã lưu trữ', archivedAt: new Date() },
  ])
  await sys.insert(schema.thread).values([
    { id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u1' },
    { id: 'th2', orgId: 'o1', spaceId: 's1', botId: 'b2', userId: 'u1' },
  ])
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

const nights = () => sys.select().from(schema.proactiveNight)

describe('claimNights', () => {
  it('chỉ nhận người đã qua 3:30 giờ của họ, một lần mỗi đêm', async () => {
    // 20:20Z = 03:20 HCM (chưa tới), 05:20 Tokyo (đã qua)
    expect((await claimNights(sys, new Date('2026-11-26T20:20:00Z'))).map((r) => [r.userId, r.night])).toEqual([['u2', '2026-11-27']])
    // 20:40Z = 03:40 HCM
    const second = await claimNights(sys, new Date('2026-11-26T20:40:00Z'))
    expect(second.map((r) => r.userId)).toEqual(['u1'])
    expect(second[0]).toMatchObject({ orgId: 'o1', night: '2026-11-27', tz: HCM })
    expect(await claimNights(sys, new Date('2026-11-26T21:00:00Z'))).toEqual([])
  })

  it('claimNights: bỏ người tắt riêng và công ty chưa bật', async () => {
    await sys.delete(schema.proactiveNight)
    await sys.insert(schema.proactivePref).values({ orgId: 'o1', userId: 'u1', enabled: false })
    // u3 thuộc o2 chưa bật; u1 tắt riêng; chỉ u2 còn lại.
    expect((await claimNights(sys, new Date('2026-11-27T21:00:00Z'))).map((r) => r.userId)).toEqual(['u2'])
    await sys.update(schema.proactivePref).set({ enabled: true }).where(eq(schema.proactivePref.userId, 'u1'))
    expect((await claimNights(sys, new Date('2026-11-27T21:00:00Z'))).map((r) => r.userId)).toEqual(['u1'])
  })

  it('claimNights: nhận lại dòng running quá 1 giờ, không nhận lại dòng mới hoặc đã xong', async () => {
    await sys.delete(schema.proactiveNight)
    const now = new Date('2026-11-27T21:00:00Z')
    const old = new Date(now.getTime() - 2 * 3_600_000)
    await sys.insert(schema.proactiveNight).values([
      { orgId: 'o1', userId: 'u1', night: '2026-11-28', state: 'running', turns: 2, note: 'cũ', updatedAt: old },
      { orgId: 'o1', userId: 'u2', night: '2026-11-28', state: 'done', updatedAt: old },
    ])
    expect((await claimNights(sys, now)).map((r) => r.userId)).toEqual(['u1'])
    const rows = await nights()
    const u1 = rows.find((r) => r.userId === 'u1')!
    expect(u1.updatedAt.getTime()).toBe(now.getTime()); expect(u1.turns).toBe(2); expect(u1.note).toBeNull(); expect(u1.state).toBe('running')
    expect(rows.find((r) => r.userId === 'u2')!.state).toBe('done')
    // running còn mới (vừa nhận) thì không nhận lại
    expect(await claimNights(sys, new Date(now.getTime() + 600_000))).toEqual([])
    // Nhận lại giữ nguyên turns: job chỉ được thêm đúng một lượt trong trần 3, lần sau nữa là vượt.
    expect(await bumpTurns(sys, { userId: 'u1', night: '2026-11-28' })).toBe(3)
    expect(await bumpTurns(sys, { userId: 'u1', night: '2026-11-28' })).toBeGreaterThan(3)
  })

  it('touchNight làm mới updated_at của đêm đang chạy nên không bị nhận lại', async () => {
    await sys.delete(schema.proactiveNight)
    const now = new Date('2026-11-27T21:00:00Z')
    await sys.insert(schema.proactiveNight).values({ orgId: 'o1', userId: 'u1', night: '2026-11-28', state: 'running', updatedAt: new Date(now.getTime() - 2 * 3_600_000) })
    await touchNight(sys, { userId: 'u1', night: '2026-11-28' })
    const [r] = await nights()
    expect(Date.now() - r!.updatedAt.getTime()).toBeLessThan(60_000)
  })

  it('finishNight và bumpTurns', async () => {
    await sys.delete(schema.proactiveNight)
    await sys.insert(schema.proactiveNight).values({ orgId: 'o1', userId: 'u1', night: '2026-11-28' })
    expect(await bumpTurns(sys, { userId: 'u1', night: '2026-11-28' })).toBe(1)
    expect(await bumpTurns(sys, { userId: 'u1', night: '2026-11-28' })).toBe(2)
    expect(await bumpTurns(sys, { userId: 'u1', night: '2026-01-01' })).toBe(Number.POSITIVE_INFINITY)
    await finishNight(sys, { userId: 'u1', night: '2026-11-28', state: 'skipped_budget', turns: 2, note: 'hết ngân sách' })
    expect((await nights())[0]).toMatchObject({ state: 'skipped_budget', turns: 2, note: 'hết ngân sách' })
  })
})

it('suggestionKey chuẩn hoá hoa thường, dấu cách, NFC', () => {
  expect(suggestionKey('b1', '  Nhắc  khách Thành Đạt ')).toBe(suggestionKey('b1', 'nhắc khách thành đạt'))
  expect(suggestionKey('b1', 'Nhắc khách Đạt'.normalize('NFD'))).toBe(suggestionKey('b1', 'Nhắc khách Đạt'.normalize('NFC')))
  expect(suggestionKey('b1', 'x')).not.toBe(suggestionKey('b2', 'x'))
})

describe('đề xuất', () => {
  const now = new Date('2026-11-27T00:00:00Z')
  const ago = (days: number) => new Date(now.getTime() - days * 86_400_000)
  const row = (id: string, state: string, days: number, userId = 'u1') => ({
    id, orgId: 'o1', spaceId: 's1', userId, botId: 'b1', title: `T ${id}`, draft: 'D', evidence: [], state, night: '2026-11-20', dedupeKey: `k-${id}`, createdAt: ago(days),
  })

  it('expireSuggestions: open quá 7 ngày thành expired; dismissed quá 90 ngày bị xoá', async () => {
    await sys.delete(schema.assistantSuggestion)
    expect(await saveSuggestions(sys, [
      row('a1', 'open', 8), row('a2', 'open', 3), row('a3', 'dismissed', 91), row('a4', 'dismissed', 30), row('a5', 'accepted', 100), row('a6', 'open', 20, 'u2'),
      { ...row('a7', 'open', 1), botId: 'b5' }, { ...row('a8', 'open', 1), botId: 'b4' },
    ])).toBe(8)
    expect(await saveSuggestions(sys, [])).toBe(0)
    expect(await expireSuggestions(sys, { userId: 'u1', now })).toBe(3)
    const rows = await sys.select().from(schema.assistantSuggestion)
    const byId = Object.fromEntries(rows.map((r) => [r.id, r.state]))
    // a7, a8: bot đã lưu trữ / đã xoá thì đề xuất mở hết hạn dù mới.
    expect(byId).toEqual({ a1: 'expired', a2: 'open', a4: 'dismissed', a6: 'open', a7: 'expired', a8: 'expired' })
    expect(rows.find((r) => r.id === 'a1')!.decidedAt).not.toBeNull()
  })

  it('suggestionMemory trả khoá đang mở và các đề xuất bị bỏ trong 90 ngày', async () => {
    await sys.delete(schema.assistantSuggestion)
    await saveSuggestions(sys, [row('b1', 'open', 1), { ...row('b2', 'dismissed', 10), dismissReason: 'đã xong' }, row('b3', 'dismissed', 120), row('b4', 'expired', 5), row('b5', 'open', 1, 'u2')])
    expect(await suggestionMemory(sys, { userId: 'u1', now })).toEqual({
      openKeys: ['k-b1'], dismissed: [{ title: 'T b2', reason: 'đã xong', key: 'k-b2' }],
    })
  })
})

describe('số liệu ngày', () => {
  it('dayRange theo múi giờ', () => {
    expect(dayRange('2026-11-26', HCM)).toEqual({ from: new Date('2026-11-25T17:00:00Z'), to: new Date('2026-11-26T17:00:00Z') })
    const NY = 'America/New_York'
    expect(dayRange('2026-03-07', NY)).toEqual({ from: new Date('2026-03-07T05:00:00Z'), to: new Date('2026-03-08T05:00:00Z') })
    expect(dayRange('2026-03-08', NY)).toEqual({ from: new Date('2026-03-08T05:00:00Z'), to: new Date('2026-03-09T04:00:00Z') }) // ngày 23 giờ
    expect(dayRange('2026-11-01', NY)).toEqual({ from: new Date('2026-11-01T04:00:00Z'), to: new Date('2026-11-02T05:00:00Z') }) // ngày 25 giờ
    expect(dayRange('2026-07-15', NY)).toEqual({ from: new Date('2026-07-15T04:00:00Z'), to: new Date('2026-07-16T04:00:00Z') })
    expect(dayRange('2026-11-26', 'Asia/Tokyo')).toEqual({ from: new Date('2026-11-25T15:00:00Z'), to: new Date('2026-11-26T15:00:00Z') })
  })

  it('costOfDay cộng usage_record theo người trong ngày địa phương', async () => {
    const base = { orgId: 'o1', spaceId: 's1', botId: 'b1', model: 'm', inputTokens: 1, outputTokens: 1 }
    await sys.insert(schema.usageRecord).values([
      { ...base, userId: 'u1', costUsd: '0.1', createdAt: new Date('2026-11-25T18:00:00Z') }, // 01:00 26/11 HCM
      { ...base, userId: 'u1', costUsd: '0.2', createdAt: new Date('2026-11-26T17:30:00Z') }, // 00:30 27/11 HCM
      { ...base, userId: 'u1', costUsd: '0.4', createdAt: new Date('2026-11-25T16:30:00Z') }, // 23:30 25/11 HCM
      { ...base, userId: 'u2', costUsd: '0.8', createdAt: new Date('2026-11-25T18:00:00Z') },
    ])
    expect(await costOfDay(sys, { orgId: 'o1', userId: 'u1', day: '2026-11-26', tz: HCM })).toBeCloseTo(0.1)
    expect(await costOfDay(sys, { orgId: 'o1', userId: 'u1', day: '2026-11-27', tz: HCM })).toBeCloseTo(0.2)
    expect(await costOfDay(sys, { orgId: 'o1', userId: 'u3', day: '2026-11-26', tz: HCM })).toBe(0)
  })

  it('runsOfDay đếm theo bot, tách lỗi; routinesOfDay đếm routine_run và liệt kê routine lỗi', async () => {
    const at = new Date('2026-11-26T03:00:00Z') // 10:00 26/11 HCM
    const r = (id: string, threadId: string, botId: string, status: string, createdAt = at) => ({ id, orgId: 'o1', spaceId: 's1', threadId, botId, userId: 'u1', status, createdAt })
    await sys.insert(schema.run).values([
      r('r1', 'th1', 'b1', 'done'), r('r2', 'th1', 'b1', 'failed'), r('r3', 'th1', 'b1', 'done'),
      r('r4', 'th2', 'b2', 'done'), r('r5', 'th2', 'b2', 'done', new Date('2026-11-28T03:00:00Z')),
    ])
    expect(await runsOfDay(sys, { userId: 'u1', day: '2026-11-26', tz: HCM })).toEqual([
      { botId: 'b1', botName: 'Lan', runs: 3, failed: 1 }, { botId: 'b2', botName: 'Mai', runs: 1, failed: 0 },
    ])
    expect(await runsOfDay(sys, { userId: 'u2', day: '2026-11-26', tz: HCM })).toEqual([])
    // GĐ 3 đợt 4: lượt mật và loại thread lạ không đếm; lượt API, việc nền vẫn đếm.
    await sys.insert(schema.thread).values([['pm', 'sealed'], ['pl', 'later-kind'], ['pa', 'api'], ['pw', 'work']].map(([id, kind]) => ({ id: id!, orgId: 'o1', spaceId: 's1', botId: 'b2', userId: 'u2', kind: kind! })))
    await sys.insert(schema.run).values(['pm', 'pl', 'pa', 'pw'].map((t) => ({ ...r(`r-${t}`, t, 'b2', 'done'), userId: 'u2' })))
    expect(await runsOfDay(sys, { userId: 'u2', day: '2026-11-26', tz: HCM })).toEqual([{ botId: 'b2', botName: 'Mai', runs: 2, failed: 0 }])

    const rt = { orgId: 'o1', spaceId: 's1', botId: 'b1', instruction: 'x', trigger: {}, timezone: HCM }
    await sys.insert(schema.routine).values([
      { ...rt, id: 'ro1', name: 'Báo cáo tuần', createdBy: 'user:u1' },
      { ...rt, id: 'ro2', name: 'Bot đặt hộ', createdBy: 'bot:b1', userId: 'u1' },
      { ...rt, id: 'ro3', name: 'Của người khác', createdBy: 'user:u2' },
      // createdBy 'user:u2' là của u2 dù cột userId ghi u1 (khớp routinePerson), không tính cho u1.
      { ...rt, id: 'ro4', name: 'u2 tạo, userId lệch', createdBy: 'user:u2', userId: 'u1' },
    ])
    const rr = (id: string, routineId: string, status: string, slot: string) => ({ id, orgId: 'o1', spaceId: 's1', routineId, status, trigger: 'schedule', scheduledFor: new Date(slot), createdAt: new Date(slot) })
    await sys.insert(schema.routineRun).values([
      rr('x1', 'ro1', 'done', '2026-11-26T01:00:00Z'), rr('x2', 'ro1', 'failed', '2026-11-26T02:00:00Z'), rr('x3', 'ro1', 'failed', '2026-11-26T03:00:00Z'),
      rr('x4', 'ro2', 'tool_error', '2026-11-26T04:00:00Z'), rr('x5', 'ro2', 'skipped', '2026-11-26T05:00:00Z'), rr('x6', 'ro2', 'missed', '2026-11-26T06:00:00Z'),
      rr('x7', 'ro3', 'failed', '2026-11-26T07:00:00Z'), rr('x9', 'ro4', 'failed', '2026-11-26T08:00:00Z'), rr('x8', 'ro1', 'done', '2026-11-28T01:00:00Z'),
    ])
    const out = await routinesOfDay(sys, { userId: 'u1', day: '2026-11-26', tz: HCM })
    expect(out.runs).toBe(4); expect(out.failed).toBe(3)
    expect(out.failedList.map((x) => x.routineId).sort()).toEqual(['ro1', 'ro2'])
    expect(out.failedList.find((x) => x.routineId === 'ro1')!.name).toBe('Báo cáo tuần')
    const u2 = await routinesOfDay(sys, { userId: 'u2', day: '2026-11-26', tz: HCM })
    expect(u2.failedList.map((x) => x.routineId).sort()).toEqual(['ro3', 'ro4'])
  })

  it('NC19: routine ẩn của workflow không tính vào báo cáo routine của ngày', async () => {
    await sys.insert(schema.workflow).values({ id: 'wf-pro', orgId: 'o1', spaceId: 's1', name: 'Ẩn', draft: { steps: [], edges: [] }, createdBy: 'u1' } as never)
    await sys.insert(schema.routine).values({ id: 'ro-wf', orgId: 'o1', spaceId: 's1', botId: 'b1', instruction: 'x', trigger: {}, timezone: HCM, name: 'wf ẩn', createdBy: 'user:u1', kind: 'workflow', workflowId: 'wf-pro' })
    const slot = new Date('2026-12-05T03:00:00Z')
    await sys.insert(schema.routineRun).values({ id: 'xwf', orgId: 'o1', spaceId: 's1', routineId: 'ro-wf', status: 'failed', trigger: 'schedule', scheduledFor: slot, createdAt: slot })
    expect(await routinesOfDay(sys, { userId: 'u1', day: '2026-12-05', tz: HCM })).toEqual({ runs: 0, failed: 0, failedList: [] })
  })
})

describe('bot', () => {
  it('accountingBot: bot nhiều lượt nhất 7 ngày, không có thì bot cũ nhất của space cá nhân', async () => {
    const now = new Date('2026-11-27T00:00:00Z')
    await sys.delete(schema.run)
    // Không có lượt: bot cũ nhất (b1) của space cá nhân; không lấy bot xoá/lưu trữ hay bot space nhóm.
    expect((await accountingBot(sys, { orgId: 'o1', userId: 'u1', now }))?.id).toBe('b1')
    expect(await accountingBot(sys, { orgId: 'o1', userId: 'u2', now })).toBeNull()
    const r = (id: string, botId: string, createdAt: Date) => ({ id, orgId: 'o1', spaceId: 's1', threadId: botId === 'b1' ? 'th1' : 'th2', botId, userId: 'u1', createdAt })
    await sys.insert(schema.run).values([
      r('q1', 'b2', new Date('2026-11-25T00:00:00Z')), r('q2', 'b2', new Date('2026-11-24T00:00:00Z')), r('q3', 'b1', new Date('2026-11-25T00:00:00Z')),
      r('q4', 'b1', new Date('2026-11-01T00:00:00Z')), r('q5', 'b1', new Date('2026-11-02T00:00:00Z')),
    ])
    expect((await accountingBot(sys, { orgId: 'o1', userId: 'u1', now }))?.id).toBe('b2') // lượt cũ hơn 7 ngày không tính
  })

  it('usableBotsOf: bot còn sống trong space người đó là thành viên', async () => {
    const ids = (await usableBotsOf(sys, { orgId: 'o1', userId: 'u2' })).map((b) => b.id)
    expect(ids).toEqual(['b3'])
    expect((await usableBotsOf(sys, { orgId: 'o1', userId: 'u1' })).map((b) => b.id).sort()).toEqual(['b1', 'b2', 'b3'])
  })
})

it('saveReport ghi đè theo (người, ngày)', async () => {
  await saveReport(sys, { orgId: 'o1', userId: 'u1', day: '2026-11-26', body: { a: 1 } })
  await saveReport(sys, { orgId: 'o1', userId: 'u1', day: '2026-11-26', body: { a: 2 } })
  const rows = await sys.select().from(schema.dailyReport)
  expect(rows).toHaveLength(1); expect(rows[0]!.body).toEqual({ a: 2 })
})
