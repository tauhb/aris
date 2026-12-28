// Lượt đã ghi Dừng mà lệnh huỷ không tới (API sập, runtime lỗi): vòng quét gửi lại, không đụng lượt khác.
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, runMigrations, schema, STOPPED, type Db } from '@aris/db'
import { staleStops } from '../src/stale-stops.ts'

let t: TestDatabase, db: Db, end: () => Promise<void>
beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values({ id: 'u1', name: 'U', email: 'u@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 's1', ownerId: 'u1' })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Tín' })
  await db.insert(schema.thread).values({ id: 'th', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u1' })
}, 120_000)
afterAll(async () => { await end?.(); await t?.drop() })

test('chỉ lượt còn running với dấu Dừng qua hai vòng quét mới bị gửi lệnh lại', async () => {
  const add = async (id: string, status: string, endReason: string | null) => { await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: 'th', botId: 'b1', userId: 'u1', status, endReason }) }
  await add('ket', 'running', STOPPED)
  await add('tin-moi', 'running', null)
  await add('da-xong', 'cancelled', STOPPED)
  const got: Array<[string, string]> = []
  const marked: string[] = []
  const held = new Map<string, string>()
  const sweep = staleStops(db, {
    supervisor: { sessionHolding: (id) => held.get(id) as never, holds: (id) => held.has(id), cancel: async (session, o) => { got.push([session, o!.runIds![0]!]); return { liveSubagents: 0, failedStale: 0 } } },
    projector: { markCancelRequested: (id) => { marked.push(id) }, cancelRun: async () => {} },
  })
  await sweep()
  expect(got).toEqual([])
  await sweep()
  expect(got).toEqual([['b1', 'ket']])
  await db.update(schema.run).set({ status: 'cancelled' }).where(eq(schema.run.id, 'ket'))
  await sweep()
  expect(got).toHaveLength(1)
  // Bot vừa đổi chủ: thread của chủ cũ suy ra khoá `<bot>+<thread>`, nhưng phiên đang chạy lượt đó vẫn là `<bot>`.
  await db.insert(schema.user).values({ id: 'u2', name: 'V', email: 'v@x.vn' })
  await db.update(schema.bot).set({ ownerId: 'u2' })
  await add('doi-chu', 'running', STOPPED)
  held.set('doi-chu', 'b1')
  await sweep(); await sweep()
  expect(got.at(-1)).toEqual(['b1', 'doi-chu'])
  expect(marked).toContain('doi-chu')
})
