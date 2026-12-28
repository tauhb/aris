// NC19: dây index.ts -> WorkflowCleanup -> purgeWorkflowData: vòng dọn theo giờ của tiến trình thật xoá lần chạy cũ và dấu vết lịch ẩn.
import { mkdtempSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import type { Graph } from '@aris/contracts/workflows'
import { createDb, insertRun, newWrappedSpaceKey, runMigrations, schema, type Db } from '@aris/db'
import { startRuntime, type Runtime } from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, rt: Runtime
const DAY = 24 * 3600_000
const NOW = new Date('2026-12-02T20:30:00Z') // 03:30 giờ Việt Nam
const graph: Graph = { steps: [{ id: 's_aaaaaaa1', kind: 'trigger.manual', name: 'Kích hoạt', config: { fields: [] }, pos: { x: 0, y: 0 } }] as Graph['steps'], edges: [] }
const count = async (tbl: string) => (await db.execute(sql.raw(`select count(*)::int as n from ${tbl}`))).rows[0]!.n as number

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 's', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.workflow).values({ id: 'w1', orgId: 'o1', spaceId: 's1', name: 'W', draft: graph, createdBy: 'u1', status: 'off', runAs: 'u1' })
  await db.insert(schema.workflowVersion).values({ id: 'v1', orgId: 'o1', spaceId: 's1', workflowId: 'w1', version: 1, graph, publishedBy: 'u1' })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Bot' })
  await db.insert(schema.routine).values({ id: 'r1', orgId: 'o1', spaceId: 's1', botId: 'b1', name: 'r', instruction: 'x', trigger: { kind: 'manual' }, timezone: 'UTC', createdBy: 'user:u1', kind: 'workflow', enabled: false })
  const w = (await db.select().from(schema.workflow))[0]!
  const r = await db.transaction((tx) => insertRun(tx, master, { workflow: w, versionId: 'v1', graphSnapshot: null, mode: 'real', trigger: 'manual', input: {}, tainted: false, runAs: 'u1' }))
  await db.execute(sql`update workflow_run set status = 'succeeded', ended_at = ${new Date(NOW.getTime() - 100 * DAY)} where id = ${r.id}`)
  await db.insert(schema.routineRun).values({ orgId: 'o1', spaceId: 's1', routineId: 'r1', scheduledFor: new Date(NOW.getTime() - 100 * DAY), status: 'done', trigger: 'manual', createdAt: new Date(NOW.getTime() - 100 * DAY) })
  rt = await startRuntime({ db, master, dataDir: mkdtempSync(join(tmpdir(), 'aris-wfc-')), gatewayUrl: 'http://127.0.0.1:9', internalSecret: 'bi-mat', routineTickMs: 3_600_000, testing: { pruneMs: 50, now: () => NOW } })
})
afterAll(async () => { await rt?.close(); await end(); await t?.drop() })

test('vòng dọn theo giờ của tiến trình gọi purgeWorkflowData: xoá lần chạy và routine_run ẩn quá 90 ngày', async () => {
  await vi.waitFor(async () => { expect(await count('workflow_run')).toBe(0); expect(await count('routine_run')).toBe(0) }, { timeout: 10_000, interval: 100 })
})
