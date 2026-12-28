// N1: sao lưu hỏng hay ngừng quá 36 giờ thì chủ công ty được báo.
import { and, eq, isNull } from 'drizzle-orm'
import { schema } from '@aris/db'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { checkBackups } from '../src/backup-watch.ts'
import { rpcClient, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi, owner: ReturnType<typeof rpcClient>, member: ReturnType<typeof rpcClient>, ownerId: string, orgCreated: Date
beforeAll(async () => {
  api = await startTestApi({ env: { ARIS_BACKUP: '1' } })
  owner = rpcClient(api, await api.signUp('chu@anphat.vn', 'Chủ'))
  await owner.members.invite({ email: 'nv@anphat.vn', role: 'admin' })
  member = rpcClient(api, await api.signUp('nv@anphat.vn', 'Nhân viên'))
  ownerId = (await owner.me.get()).user.id
  const [org] = await api.deps.systemDb.select().from(schema.organization)
  orgCreated = org!.createdAt
})
afterAll(async () => { await api?.close() })
beforeEach(async () => { await api.deps.systemDb.delete(schema.backupRun); await api.deps.systemDb.delete(schema.notification) })

const hours = (n: number) => new Date(orgCreated.getTime() + n * 3600_000)
const run = (at: Date, status: 'ok' | 'failed' = 'ok', errorCode: string | null = null) =>
  api.deps.systemDb.insert(schema.backupRun).values({ id: crypto.randomUUID(), startedAt: at, finishedAt: at, status, errorCode, bytes: 2048, destination: 'local' })
const open = async () => (await api.deps.systemDb.select().from(schema.notification).where(and(eq(schema.notification.type, 'backup.problem'), isNull(schema.notification.resolvedAt))))
const keys = async () => (await open()).map((n) => [n.userId, n.dedupeKey])
const check = (at: Date) => checkBackups(api.deps.systemDb, at)

test('quá 36 giờ: báo chủ đúng một lần, có bản mới thì tắt, ngừng lại thì báo lại', async () => {
  await check(hours(35))
  expect(await open()).toEqual([])
  await check(hours(37)); await check(hours(38))
  expect(await keys()).toEqual([[ownerId, 'backup:stale']])
  await run(hours(39)); await check(hours(40))
  expect(await open()).toEqual([])
  await check(hours(80))
  expect(await keys()).toEqual([[ownerId, 'backup:stale']])
})

test('lượt hỏng thì báo kèm mã; bản tốt sau đó tắt báo', async () => {
  await run(hours(1)); await run(hours(2), 'failed', 'DUMP_FAILED'); await check(hours(3))
  expect(await keys()).toEqual([[ownerId, 'backup:failed']])
  expect((await open())[0]!.body).toContain('DUMP_FAILED')
  await run(hours(4)); await check(hours(5))
  expect(await open()).toEqual([])
})

test('không gửi ra ngoài được thì báo riêng', async () => {
  await run(hours(1), 'ok', 'OFFSITE_FAILED'); await check(hours(2))
  expect(await keys()).toEqual([[ownerId, 'backup:offsite']])
})

test('thẻ Sao lưu: chỉ chủ xem được', async () => {
  await run(hours(1))
  expect(await owner.admin.backup.status({})).toMatchObject({ enabled: true, offsite: false, lastOk: { bytes: 2048, destination: 'local' } })
  await expect(member.admin.backup.status({})).rejects.toMatchObject({ code: 'FORBIDDEN' })
})
