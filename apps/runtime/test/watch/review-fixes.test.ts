// NC21b: sửa lỗi review cuối nhánh: danh sách cho phép tool của lượt Theo dõi (I4) và tool routine không thấy Theo dõi (I3).
import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createRoutine, createDb, newWrappedSpaceKey, runMigrations, schema, WATCH_TOOL_DENIED_TEXT, type Db } from '@aris/db'
import { RoutineTools } from '../../src/routines/tools.ts'
import { watchCallDenied } from '../../src/watch/tools.ts'
import { privateSession } from '../../src/session-key.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, tools: RoutineTools

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Chung', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris' })
  await db.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1' })
  tools = new RoutineTools({ db, master, skip: () => {} })
}, 120_000)
afterAll(async () => { await end?.(); await t?.drop() })

test('I4: lượt Theo dõi chỉ qua được bốn tool; tool nhắn/hỏi/xin bí mật/máy tính đều bị chặn bằng câu cố định', () => {
  const watching = (id: string) => id === 'w1'
  for (const tool of ['connectors.find', 'connectors.use', 'watch.report', 'routine.skip']) expect(watchCallDenied(watching, 'w1', tool)).toBeNull()
  for (const tool of ['human.message', 'human.ask', 'secrets.request', 'secrets.http', 'bot.message', 'bot.handoff', 'guest.pass', 'fleet.spawn', 'routine.create', 'routine.update',
    'memory.save', 'kb.search', 'shell', 'fs.write', 'app.publish', 'voice.speak', 'plot.render', 'approval.request', 'skill.save']) {
    expect(watchCallDenied(watching, 'w1', tool), tool).toBe(WATCH_TOOL_DENIED_TEXT)
  }
  expect(WATCH_TOOL_DENIED_TEXT).toBe('Lượt Theo dõi chỉ được đọc Gmail/Lịch và gọi watch_report.')
  // Ngoài lượt Theo dõi (lượt thường, không có runId) không bị đụng tới.
  expect(watchCallDenied(watching, 'run-thuong', 'human.message')).toBeNull()
  expect(watchCallDenied(watching, undefined, 'human.message')).toBeNull()
})

test('I3: tool routine của bot không liệt kê, sửa hay huỷ Theo dõi (dù cùng bot, cùng chủ)', async () => {
  const mk = (name: string, kind: 'routine' | 'watch_account') => db.transaction((tx) => createRoutine(tx, master, {
    spaceId: 's1', botId: 'b1', name, instruction: 'Xem thư', trigger: { kind: 'schedule', every: 'hour' }, createdBy: 'user:u1', userId: 'u1', kind,
  }))
  const normal = await mk('Routine thường', 'routine')
  const watch = await mk('Theo dõi thư', 'watch_account')
  const call = (tool: string, args: Record<string, unknown>) => tools.handleCall('space:s1', { type: 'computer.call', callId: `c-${tool}`, botId: 'b1', session: privateSession('b1'), runId: undefined, tool: tool as never, args })
  const listed = await call('routine.list', {})
  expect(listed.ok).toBe(true)
  expect((JSON.parse((listed as { text: string }).text) as Array<{ id: string }>).map((x) => x.id)).toEqual([normal.id])
  for (const [tool, args] of [['routine.update', { id: watch.id, name: 'Đổi' }], ['routine.cancel', { id: watch.id }]] as const) {
    const r = await call(tool, args)
    expect(r.ok, tool).toBe(false)
    expect((r as { text: string }).text).toContain('NOT_FOUND')
  }
  const [row] = await db.select().from(schema.routine).where(eq(schema.routine.id, watch.id))
  expect(row).toMatchObject({ name: 'Theo dõi thư', archivedAt: null })
  // Đối chứng: routine thường cùng đường vẫn sửa được.
  expect((await call('routine.update', { id: normal.id, name: 'Đổi tên' })).ok).toBe(true)
})
