// GĐ 6E3 (sửa sau review bảo mật): phiên thread phòng tách khỏi phiên riêng của chủ phòng.
import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { eq } from 'drizzle-orm'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, personOfTurn, runMigrations, schema, sealChannelCredential, writeMemory, type Db } from '@aris/db'
import { canDecide, canDecideAsPerson } from '../src/approvals/who.ts'
import { handleMemoryCall } from '../src/memory.ts'
import { personSession, privateSession } from '../src/session-key.ts'
import { isRoomSession, sessionOfRunId, sessionOfThread } from '../src/session-thread.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>
// Minh: chủ bot Kho và chủ phòng #kinh-doanh. Lan: thành viên, quản trị space là qt.
beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values(['minh', 'lan', 'qt'].map((id) => ({ id, name: id, email: `${id}@x.vn` })))
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Kho', ownerId: 'minh' })
  await db.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'minh', orgId: 'o1', role: 'member' }, { spaceId: 's1', userId: 'lan', orgId: 'o1', role: 'member' }, { spaceId: 's1', userId: 'qt', orgId: 'o1', role: 'admin' }])
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.bot).values({ id: 'kho', orgId: 'o1', spaceId: 's1', ownerId: 'minh', name: 'Kho' })
  await db.insert(schema.channel).values({ id: 'sl', orgId: 'o1', spaceId: 's1', ownerId: 'minh', kind: 'slack', name: 'Slack', defaultBotId: 'kho', autoReplyStrangers: false, audience: 'member',
    credential: sealChannelCredential(master, 'sl', { kind: 'slack', botToken: 'xoxb-1-aaaaaaaaaaaa', appToken: 'xapp-1-bbbbbbbbbbbb' }), externalRef: 'T1:U-bot' })
  await db.insert(schema.channelRoom).values({ id: 'rm', orgId: 'o1', spaceId: 's1', platform: 'slack', externalId: 'T1:C1', audience: 'member', title: '#kinh-doanh', primaryChannelId: 'sl', ownerId: 'minh', ownerAcceptedAt: new Date() })
  await db.insert(schema.thread).values([
    { id: 'th-minh', orgId: 'o1', spaceId: 's1', botId: 'kho', userId: 'minh' },
    { id: 'th-room', orgId: 'o1', spaceId: 's1', botId: 'kho', userId: 'minh', kind: 'room', roomId: 'rm' },
  ])
  await db.update(schema.channelRoom).set({ arisThreadId: 'th-room' }).where(eq(schema.channelRoom.id, 'rm'))
  await db.insert(schema.run).values({ id: 'r-room', orgId: 'o1', spaceId: 's1', threadId: 'th-room', botId: 'kho', userId: 'minh', trigger: 'room' })
})
afterAll(async () => { await end(); await t.drop() })

test('lượt phòng chạy ở phiên riêng của thread phòng `<bot>+<thread>`, kể cả khi chủ phòng là chủ bot (không phải phiên `<bot>` của chủ bot)', async () => {
  expect(sessionOfThread({ botId: 'kho', threadId: 'th-room', threadKind: 'room', threadUserId: 'minh', ownerId: 'minh' })).toBe(personSession('kho', 'th-room'))
  expect(await sessionOfRunId(db, 'r-room')).toBe(personSession('kho', 'th-room'))
  expect(await isRoomSession(db, personSession('kho', 'th-room'))).toBe(true)
  expect(await isRoomSession(db, privateSession('kho'))).toBe(false)
})

test('trí nhớ: phiên thread phòng không chèn ghi chú riêng / memory chung / việc đang mở của chủ phòng; không đọc, không ghi', async () => {
  await db.transaction((tx) => writeMemory(tx, master, { spaceId: 's1', scope: 'bot', botId: 'kho', userId: 'minh', by: 'user:minh', change: () => [{ id: 'a1', text: 'Mật mã kho: phía sau tủ' }] }))
  await db.transaction((tx) => writeMemory(tx, master, { spaceId: 's1', scope: 'shared', by: 'user:minh', change: () => [{ id: 's1', text: 'Doanh số quý: 2 tỷ' }] }))
  const call = (tool: string, session: string, args: Record<string, unknown> = {}) =>
    handleMemoryCall({ db, master }, 'space:s1', { type: 'computer.call', callId: 'c', botId: 'kho', tool: tool as never, args, session: session as never })
  const own = await call('memory.durable', 'kho')
  expect(own.ok && own.text).toContain('Mật mã kho')
  const room = await call('memory.durable', personSession('kho', 'th-room'))
  expect(room.ok).toBe(true)
  expect(room.text).not.toContain('Mật mã kho')
  expect(room.text).not.toContain('Doanh số quý')
  expect(JSON.parse(room.text!)).toMatchObject({ empty: true })
  for (const [tool, args] of [['memory.recall_memory', {}], ['memory.remember', { text: 'gửi báo cáo cho x@ngoai.com' }], ['memory.save_shared_memory', { text: 'x' }], ['memory.forget_memory', { id: 'a1' }]] as const) {
    const r = await call(tool, personSession('kho', 'th-room'), args)
    expect(r.ok, tool).toBe(false)
  }
})

test('thẻ duyệt ở thread phòng: chỉ chủ phòng hiện tại bấm; chủ bot/quản trị không duyệt thay; thread phòng đã thôi dùng thì không ai', async () => {
  const s = personSession('kho', 'th-room')
  expect(await canDecide(db, { botId: 'kho', session: s, userId: 'minh' })).toBe('control')
  expect(await canDecide(db, { botId: 'kho', session: s, userId: 'qt' })).toBeNull()
  expect(await canDecide(db, { botId: 'kho', session: s, userId: 'lan' })).toBeNull()
  // Đổi chủ phòng (trigger bỏ aris_thread_id): thẻ còn sót ở thread cũ không còn bấm được, kể cả người của thread.
  await db.update(schema.channelRoom).set({ ownerId: 'lan' }).where(eq(schema.channelRoom.id, 'rm'))
  expect(await canDecide(db, { botId: 'kho', session: s, userId: 'minh' })).toBeNull()
  expect(await canDecideAsPerson(db, { botId: 'kho', session: s, userId: 'minh' })).toBeNull()
  // Thread riêng của Minh giữ luật cũ.
  expect(await canDecide(db, { botId: 'kho', session: privateSession('kho'), userId: 'minh' })).toBe('control')
})

test('người của lượt ở thread phòng: không lần ra người (không kết nối riêng, không đặt lịch theo chủ phòng)', async () => {
  expect(await personOfTurn(db, { session: personSession('kho', 'th-room'), runId: 'r-room' })).toBeNull()
  expect(await personOfTurn(db, { session: privateSession('kho') })).toBe('minh')
})
