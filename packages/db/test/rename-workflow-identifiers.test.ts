// Migration đổi định danh workflow: chạy lại phần SQL trên dữ liệu tên cũ, hai lần, kết quả phải giống nhau.
import { randomBytes } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { upgradeLegacyGraph } from '@aris/contracts'
import { createDb, newWrappedSpaceKey, runMigrations, schema, type Db } from '../src/index.ts'

const DRIZZLE = fileURLToPath(new URL('../drizzle', import.meta.url))
const legacy = JSON.parse(readFileSync(fileURLToPath(new URL('../../contracts/test/fixtures/legacy-graph.json', import.meta.url)), 'utf8'))
let t: TestDatabase, sys: Db, end: () => Promise<void>

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); sys = s.db; end = () => s.pool.end()
  await sys.insert(schema.user).values({ id: 'u1', name: 'Lan', email: 'u1@x.vn' })
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'A', ownerId: 'u1' })
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(randomBytes(32), 's1') })
  const scope = { orgId: 'o1', spaceId: 's1' }
  await sys.insert(schema.workflow).values({ ...scope, id: 'w1', name: 'Cũ', draft: legacy, createdBy: 'u1' })
  await sys.insert(schema.workflowVersion).values({ ...scope, id: 'v1', workflowId: 'w1', version: 1, graph: legacy })
  await sys.insert(schema.workflowDraftBackup).values({ ...scope, id: 'b1', workflowId: 'w1', graph: legacy, revision: 1, byUserId: 'u1', botId: 'bot1' })
  await sys.insert(schema.workflowRun).values({ ...scope, id: 'r1', workflowId: 'w1', versionId: 'v1', mode: 'real', trigger: 'manual', status: 'waiting', runAs: 'u1' } as never)
  const step = (id: string, stepId: string, seq: number, port: string, errorCode: string | null = null) => ({ ...scope, id, runId: 'r1', stepId, seq, status: 'succeeded', port, errorCode })
  await sys.insert(schema.workflowStepRun).values([
    step('sr1', 's_send0001', 1, 'xong', 'GIAN_DOAN'), step('sr2', 's_switch01', 2, 'loi'), step('sr3', 's_switch01', 3, 'khac'), step('sr4', 's_approve1', 4, 'tu_choi'),
  ])
  await sys.insert(schema.workflowApproval).values({ ...scope, id: 'a1', workflowId: 'w1', runId: 'r1', stepRunId: 'sr4', approvers: ['u1'], proposal: 'x', decision: 'tu_choi', expiresAt: new Date('2027-01-01'),
    choices: [{ key: 'duyet', name: 'Duyệt' }, { key: 'tu_choi', name: 'Từ chối' }, { key: 'lua_chon_3', name: 'Khác' }, { key: 'giu_nguyen', name: 'Giữ' }] } as never)
})
afterAll(async () => { await end?.(); await t?.drop() })

async function replay() {
  const file = readdirSync(DRIZZLE).find((f) => f.endsWith('_rename_workflow_identifiers.sql'))!
  for (const stmt of readFileSync(join(DRIZZLE, file), 'utf8').split('--> statement-breakpoint')) await sys.execute(sql.raw(stmt))
}
const snapshot = async () => ({
  draft: (await sys.select({ g: schema.workflow.draft }).from(schema.workflow).where(eq(schema.workflow.id, 'w1')))[0]!.g,
  version: (await sys.select({ g: schema.workflowVersion.graph }).from(schema.workflowVersion))[0]!.g,
  backup: (await sys.select({ g: schema.workflowDraftBackup.graph }).from(schema.workflowDraftBackup))[0]!.g,
  steps: (await sys.execute(sql`select id, port, error_code from workflow_step_run order by seq`)).rows,
  approval: (await sys.execute(sql`select choices, decision from workflow_approval`)).rows[0],
})

test('đổi cổng, khoá duyệt, biến, trường dành riêng và mã lỗi; chạy lại không đổi thêm', async () => {
  await replay()
  const first = await snapshot()
  const expected = upgradeLegacyGraph(legacy)
  expect(first.draft).toEqual(expected)
  expect(first.version).toEqual(expected)
  expect(first.backup).toEqual(expected)
  expect(first.steps).toEqual([
    { id: 'sr1', port: 'done', error_code: 'INTERRUPTED' }, { id: 'sr2', port: 'loi', error_code: null },
    { id: 'sr3', port: 'other', error_code: null }, { id: 'sr4', port: 'reject', error_code: null },
  ])
  expect(first.approval).toEqual({ decision: 'reject', choices: [{ key: 'approve', name: 'Duyệt' }, { key: 'reject', name: 'Từ chối' }, { key: 'choice_3', name: 'Khác' }, { key: 'giu_nguyen', name: 'Giữ' }] })
  await replay()
  expect(await snapshot()).toEqual(first)
})
