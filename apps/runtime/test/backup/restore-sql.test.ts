// N1: các câu đóng việc dở sau khôi phục phải chạy được trên schema thật.
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, runMigrations, schema } from '@aris/db'
import { UNFINISHED } from '../../src/backup/restore.ts'

let t: TestDatabase
beforeAll(async () => { t = await createTestDatabase(); await runMigrations(t.ownerUrl) })
afterAll(async () => { await t?.drop() })

test('mọi câu chạy được, kể cả chạy lại', async () => {
  const { db, pool } = createDb(t.ownerUrl)
  try {
    for (const statement of [...UNFINISHED, ...UNFINISHED]) await expect(db.execute(sql.raw(statement)), statement).resolves.toBeDefined()
  } finally {
    await pool.end()
  }
})

test('giữ workflow chỉ đợi người hay đợi giờ; huỷ cây đang làm hoặc đang đợi bot, con, thử lại', async () => {
  const { db, pool } = createDb(t.ownerUrl)
  try {
    await db.insert(schema.user).values({ id: 'u1', name: 'Lan', email: 'lan@x.vn' })
    await db.insert(schema.organization).values({ id: 'o1', name: 'An Phát', slug: 'o1' })
    await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Nhóm', ownerId: 'u1' })
    await db.insert(schema.workflow).values({ id: 'w1', orgId: 'o1', spaceId: 's1', name: 'Quy trình', createdBy: 'u1', draft: '{}' } as never)
    const cases = [['approval', 'waiting'], ['timer', 'waiting'], ['email', 'cancelled'], ['bot', 'cancelled'], ['retry', 'cancelled'], ['children', 'cancelled']] as const
    for (const [reason] of cases) {
      await db.insert(schema.workflowRun).values({ id: reason, orgId: 'o1', spaceId: 's1', workflowId: 'w1', mode: 'real', trigger: 'manual', status: 'waiting' } as never)
      await db.insert(schema.workflowStepRun).values({ id: `s-${reason}`, orgId: 'o1', spaceId: 's1', runId: reason, stepId: 'a', seq: 1, status: 'waiting', waitReason: reason } as never)
    }
    for (const statement of UNFINISHED) await db.execute(sql.raw(statement))
    const runs = new Map((await db.select().from(schema.workflowRun)).map((r) => [r.id, r.status]))
    const steps = new Map((await db.select().from(schema.workflowStepRun)).map((r) => [r.runId, r.status]))
    for (const [reason, status] of cases) expect([reason, runs.get(reason), steps.get(reason)]).toEqual([reason, status, status])
  } finally {
    await pool.end()
  }
})

test('cây lồng nhau: cha đợi con chỉ còn đợi người thì giữ; con tự chạy tiếp thì huỷ; quyết định đã có và sự kiện chờ phát không chạy lại', async () => {
  const { db, pool } = createDb(t.ownerUrl)
  try {
    const run = (id: string, status: string, extra: Record<string, unknown> = {}) =>
      db.insert(schema.workflowRun).values({ id, orgId: 'o1', spaceId: 's1', workflowId: 'w1', mode: 'real', trigger: 'manual', status, ...extra } as never)
    const step = (runId: string, waitReason: string) =>
      db.insert(schema.workflowStepRun).values({ id: `s-${runId}`, orgId: 'o1', spaceId: 's1', runId, stepId: 'a', seq: 1, status: 'waiting', waitReason } as never)
    const kid = (id: string, parent: string, status: string, extra: Record<string, unknown> = {}, index = 0) =>
      run(id, status, { parentRunId: parent, rootRunId: parent, parentStepId: 'a', childIndex: index, childKind: 'item', ...extra })
    // Cha gọi con, con chờ duyệt; vòng lặp còn con giữ chưa nhả.
    await run('keep', 'waiting'); await step('keep', 'children')
    await kid('keep-kid', 'keep', 'waiting'); await step('keep-kid', 'approval')
    await kid('keep-held', 'keep', 'queued', { held: true }, 1)
    // Con đang đợi bot: cả cây phải huỷ.
    await run('gone', 'waiting'); await step('gone', 'children')
    await kid('gone-kid', 'gone', 'waiting'); await step('gone-kid', 'bot')
    // Người đã quyết trước lúc sao lưu: máy cũ có thể đã đi tiếp.
    await run('decided', 'waiting'); await step('decided', 'approval')
    const approval = (id: string, runId: string, decision: string | null) => db.insert(schema.workflowApproval)
      .values({ id, orgId: 'o1', spaceId: 's1', workflowId: 'w1', stepRunId: `s-${runId}`, approvers: [], proposal: 'x', choices: [], expiresAt: new Date(Date.now() + 86_400_000), decision } as never)
    await approval('a1', 'decided', 'approve')
    await approval('a2', 'gone-kid', null)
    await db.insert(schema.workflowEvent).values({ orgId: 'o1', spaceId: 's1', workflowId: 'w1', sourceKey: 'k', payload: 'x' } as never)

    for (const statement of UNFINISHED) await db.execute(sql.raw(statement))

    const runs = new Map((await db.select().from(schema.workflowRun)).map((r) => [r.id, r]))
    expect(['keep', 'keep-kid', 'keep-held', 'gone', 'gone-kid', 'decided'].map((id) => [id, runs.get(id)!.status]))
      .toEqual([['keep', 'waiting'], ['keep-kid', 'waiting'], ['keep-held', 'queued'], ['gone', 'cancelled'], ['gone-kid', 'cancelled'], ['decided', 'cancelled']])
    // Lần chạy bị đóng phải có giờ kết thúc, nếu không việc dọn sau 90 ngày bỏ qua nó.
    expect(runs.get('gone')!.endedAt).toBeTruthy()
    const steps = new Map((await db.select().from(schema.workflowStepRun)).map((r) => [r.id, r]))
    expect([steps.get('s-gone-kid')!.endedAt !== null, steps.get('s-gone-kid')!.waitReason]).toEqual([true, null])
    expect((await db.select().from(schema.workflowApproval)).find((a) => a.id === 'a2')!.closedReason).toBe('cancelled')
    expect((await db.select().from(schema.workflowEvent))[0]!.dispatchedAt).toBeTruthy()
  } finally {
    await pool.end()
  }
})

test('khôi phục: lượt đỗ vì ngân sách bị huỷ, chỗ giữ tiền còn mở bị xoá', async () => {
  const { db, pool } = createDb(t.ownerUrl)
  try {
    await db.insert(schema.user).values({ id: 'u2', name: 'An', email: 'an@x.vn' })
    await db.insert(schema.organization).values({ id: 'o2', name: 'O2', slug: 'o2' })
    await db.insert(schema.space).values({ id: 's2', orgId: 'o2', name: 'S', ownerId: 'u2' })
    await db.insert(schema.bot).values({ id: 'b2', orgId: 'o2', spaceId: 's2', ownerId: 'u2', name: 'B' })
    await db.insert(schema.thread).values({ id: 'th2', orgId: 'o2', spaceId: 's2', botId: 'b2' })
    await db.insert(schema.run).values({ id: 'r2', orgId: 'o2', spaceId: 's2', threadId: 'th2', botId: 'b2', status: 'parked', parkReason: 'budget', parkedSince: new Date() })
    await db.insert(schema.budgetHold).values({ callId: 'c1', orgId: 'o2', scope: 'org', scopeId: 'o2', month: '2026-12', usd: '1', expiresAt: new Date(Date.now() + 600_000) })
    for (const statement of UNFINISHED) await db.execute(sql.raw(statement))
    expect((await db.select().from(schema.run)).find((r) => r.id === 'r2')).toMatchObject({ status: 'cancelled', parkedSince: null })
    expect(await db.select().from(schema.budgetHold)).toEqual([])
  } finally {
    await pool.end()
  }
})

test('lượt khách đang gom hay đang làm lúc sao lưu: không chạy lại, chuyển người xem', async () => {
  const { db, pool } = createDb(t.ownerUrl)
  try {
    await db.insert(schema.channel).values({ id: 'ch', orgId: 'o1', spaceId: 's1', ownerId: 'u1', kind: 'email', name: 'Hộp', credential: 'x', externalRef: 'h@x.vn', autoReplyStrangers: false } as never)
    const thread = (id: string, extra: Record<string, unknown>) => db.insert(schema.channelThread).values({ id, orgId: 'o1', channelId: 'ch', externalId: id, kind: 'direct', ...extra } as never)
    await thread('due', { turnDueAt: new Date(), turnFirstAt: new Date() })
    await thread('busy', { turnStartedAt: new Date() })
    await thread('quiet', {})
    // Hội thoại đang bị giới hạn mà còn lượt dở cũng phải có người xem; lượt dở trong phòng nhiều bot thì cả phòng cần người.
    await thread('limited', { state: 'limited', turnDueAt: new Date() })
    await db.insert(schema.channelRoom).values({ id: 'r1', orgId: 'o1', spaceId: 's1', platform: 'slack', externalId: 'g', audience: 'member', title: 'Nhóm' } as never)
    await db.insert(schema.channel).values({ id: 'ch2', orgId: 'o1', spaceId: 's1', ownerId: 'u1', kind: 'email', name: 'Hộp 2', credential: 'x', externalRef: 'k@x.vn', autoReplyStrangers: false } as never)
    await thread('roomBusy', { roomId: 'r1', turnStartedAt: new Date() })
    await thread('roomPeer', { roomId: 'r1', channelId: 'ch2' })
    for (const statement of [...UNFINISHED, ...UNFINISHED]) await db.execute(sql.raw(statement))
    const rows = new Map((await db.select().from(schema.channelThread)).map((r) => [r.id, r]))
    expect(['limited', 'roomBusy', 'roomPeer'].map((id) => rows.get(id)!.state)).toEqual(['needs_human', 'needs_human', 'needs_human'])
    expect(['due', 'busy', 'quiet'].map((id) => [rows.get(id)!.state, rows.get(id)!.turnDueAt, rows.get(id)!.turnStartedAt, rows.get(id)!.turnFirstAt]))
      .toEqual([['needs_human', null, null, null], ['needs_human', null, null, null], ['bot', null, null, null]])
    expect((await db.select().from(schema.channelHandoff)).map((h) => [h.threadId, h.reason, h.source]).sort()).toEqual([['busy', 'stale', 'system'], ['due', 'stale', 'system'], ['limited', 'stale', 'system'], ['roomBusy', 'stale', 'system']])
  } finally {
    await pool.end()
  }
})
