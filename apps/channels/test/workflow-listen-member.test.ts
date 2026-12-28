// NC19 Task 16 (vòng sửa): kích hoạt workflow từ kênh Thành viên (chat riêng, phòng "Mọi tin"), ghi sự kiện cùng giao dịch lưu tin.
import { randomUUID } from 'node:crypto'
import { and, asc, eq, isNull } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { claimWorkflowEvents, joinRoom, markWorkflowEvents, schema } from '@aris/db'
import type { FakeSlack } from '@aris/testkit'
import type { Graph } from '@aris/contracts/workflows'
import { ingest } from '../src/ingest.ts'
import { MemberApiError, type MemberSendP } from '../src/member/api.ts'
import { WorkflowListen } from '../src/workflow-listen.ts'
import type { Harness } from './harness.ts'
import { seedRun, startMemberHarness } from './member-setup.ts'

let h: Harness, sl: FakeSlack
const sent: MemberSendP[] = []
let n = 1, ts = 1
let fail: MemberApiError | null = null

let k = 0
async function listening(config: Record<string, unknown> = {}) {
  await h.db.update(schema.workflow).set({ status: 'off' }) // mỗi test chỉ một workflow nghe
  const id = `wm${++k}-${randomUUID().slice(0, 6)}`
  const g = { steps: [{ id: 's_trig0001', kind: 'trigger.channel', name: 'Tin kênh', config: { channelId: 'slm', roomId: null, match: { mode: 'any', value: '' }, guestsOnly: false, ...config }, pos: { x: 0, y: 0 } }], edges: [] } as unknown as Graph
  await h.db.insert(schema.workflow).values({ id, orgId: 'o1', spaceId: 's1', name: `Quy trình ${k}`, draft: g, createdBy: 'lan', status: 'on', runAs: 'lan' })
  await h.db.insert(schema.workflowVersion).values({ id: `v-${id}`, orgId: 'o1', spaceId: 's1', workflowId: id, version: 1, graph: g, publishedBy: 'lan' })
  await h.db.update(schema.workflow).set({ currentVersionId: `v-${id}` }).where(eq(schema.workflow.id, id))
  return id
}
const pending = () => h.db.select().from(schema.workflowEvent).where(isNull(schema.workflowEvent.dispatchedAt)).orderBy(asc(schema.workflowEvent.id))
const drain = () => h.db.transaction(async (tx) => { const e = await claimWorkflowEvents(tx, h.master, 100); await markWorkflowEvents(tx, e.map((x) => x.id), new Date()); return e })
const dm = (text: string, o: { id?: string } = {}) => ingest(h.d, 'slm', { type: 'message', message: { thread: { kind: 'direct', externalId: 'D-minh' }, from: { externalId: 'U-minh', name: 'Minh' }, externalId: o.id ?? `7.${ts++}`, text, mentionsBot: true, at: h.now() } })
/** Nhóm (không vào phòng) nhắc bot: kênh Thành viên chỉ kích hoạt workflow từ nhóm, không từ chat riêng (C1). */
const ment = (text: string, o: { id?: string } = {}) => ingest(h.d, 'slm', { type: 'message', message: { thread: { kind: 'group', externalId: 'C-nhom', title: '#nhom' }, from: { externalId: 'U-minh', name: 'Minh' }, externalId: o.id ?? `5.${ts++}`, text, mentionsBot: true, at: h.now() } })
const say = (text: string, o: { id?: string } = {}) => ingest(h.d, 'slm', { type: 'message', message: { thread: { kind: 'group', externalId: 'C-kd', title: '#kinh-doanh' }, from: { externalId: 'U-lan', name: 'Lan' }, externalId: o.id ?? `9.${ts++}`, text, mentionsBot: false, at: h.now() } })

beforeAll(async () => {
  ({ h, sl } = await startMemberHarness())
  vi.spyOn(console, 'error').mockImplementation(() => {})
  h.d.workflowListen = new WorkflowListen({ sys: h.db, master: h.master, ttlMs: 0 })
  h.d.member = { async send(p) { if (fail) throw fail; sent.push(p); const runId = `wr${n++}`; await seedRun(h, { runId, userId: p.userId, botId: 'b1' }); return { threadId: `th-${p.userId}`, runId, messageId: `m-${runId}`, eventSeq: 1, botId: 'b1', duplicate: false } }, async answer() {}, session: async () => { throw new Error('không dùng') } }
  await h.db.insert(schema.channelMemberLink).values([{ channelId: 'slm', externalUserId: 'U-minh', userId: 'minh', orgId: 'o1', email: 'minh@anphat.vn' }, { channelId: 'slm', externalUserId: 'U-lan', userId: 'lan', orgId: 'o1', email: 'lan@anphat.vn' }])
})
afterAll(async () => { vi.restoreAllMocks(); await h.close(); await sl.close() })

test('C1: chat riêng KHÔNG kích hoạt workflow (tin riêng của người khác không thành dữ liệu của workflow); nhóm nhắc bot thì có; lệnh /moi, /phien không; tin trùng không lặp', async () => {
  const wid = await listening()
  expect(await dm('tóm tắt đơn hôm nay', { id: 'dm-1' })).toBe('scheduled')
  expect(await dm('tóm tắt đơn hôm nay', { id: 'dm-1' })).toBe('duplicate')
  expect(await pending()).toEqual([])
  expect(await ment('tóm tắt đơn hôm nay', { id: 'gm-1' })).toBe('scheduled')
  expect(await ment('tóm tắt đơn hôm nay', { id: 'gm-1' })).toBe('duplicate')
  const evs = await drain()
  expect(evs).toHaveLength(1)
  expect(evs[0]).toMatchObject({ workflowId: wid })
  expect(evs[0]!.payload).toMatchObject({ channel: { id: 'slm' }, text: 'tóm tắt đơn hôm nay', conversation: { threadId: expect.any(String) } })
  h.d.member!.session = async () => ({ text: 'ok' }) as never
  await dm('/moi', { id: 'dm-cmd' })
  expect(await pending()).toEqual([])
})

test('N3: lỗi tạm của API: tin bị xoá để nhận lại nhưng sự kiện đã ghi giữ nguyên; gửi lại thì vẫn đúng một sự kiện (khoá chống trùng bền)', async () => {
  const wid = await listening()
  fail = new MemberApiError('INTERNAL', 'API chưa chạy')
  await expect(ment('doanh số?', { id: 'gm-retry' })).rejects.toThrow()
  expect((await pending()).filter((r) => r.workflowId === wid)).toHaveLength(1)
  fail = null
  expect(await ment('doanh số?', { id: 'gm-retry' })).toBe('scheduled')
  expect((await pending()).filter((r) => r.workflowId === wid)).toHaveLength(1)
  await drain()
  // Sự kiện đã phát rồi mới nhận lại (webhook gửi lại sau khi tin bị xoá): vẫn không chạy lần hai.
  await h.db.delete(schema.channelMessage).where(eq(schema.channelMessage.externalId, 'gm-retry'))
  expect(await ment('doanh số?', { id: 'gm-retry' })).toBe('scheduled')
  expect(await pending()).toEqual([])
})

test('I1: phòng Thành viên "Mọi tin": mọi tin đã lưu kích hoạt, kể cả tin không nhắc bot và chủ phòng chưa nhận', async () => {
  expect(await say('chào cả nhà')).toBe('ignored')
  const [g] = await h.db.select().from(schema.channelThread).where(and(eq(schema.channelThread.channelId, 'slm'), eq(schema.channelThread.externalId, 'C-kd')))
  const room = (await h.db.transaction((tx) => joinRoom(tx, { threadId: g!.id, audience: 'member', ownerId: 'minh' })))!.roomId
  await h.db.update(schema.channelRoom).set({ listen: 'all' }).where(eq(schema.channelRoom.id, room))
  const wid = await listening({ roomId: room })
  expect(await say('doanh số tuần này sao rồi', { id: 'room-1' })).toBe('ignored') // chủ phòng chưa nhận: bot không chạy
  const evs = await drain()
  expect(evs).toHaveLength(1)
  expect(evs[0]).toMatchObject({ workflowId: wid })
  expect(evs[0]!.payload).toMatchObject({ channel: { id: 'slm' }, text: 'doanh số tuần này sao rồi', conversation: { threadId: g!.id, roomId: room } })
  expect(await say('doanh số tuần này sao rồi', { id: 'room-1' })).toBe('duplicate')
  expect(await pending()).toEqual([])
})

test('N3: phòng Thành viên nhắc bot: API lỗi tạm xoá tin rồi nhận lại không sinh sự kiện lần hai', async () => {
  const [g] = await h.db.select().from(schema.channelThread).where(and(eq(schema.channelThread.channelId, 'slm'), eq(schema.channelThread.externalId, 'C-kd')))
  await h.db.update(schema.channelRoom).set({ ownerAcceptedAt: h.now() }).where(eq(schema.channelRoom.id, g!.roomId!))
  const wid = await listening({ roomId: g!.roomId })
  const mention = () => ingest(h.d, 'slm', { type: 'message', message: { thread: { kind: 'group', externalId: 'C-kd', title: '#kinh-doanh' }, from: { externalId: 'U-lan', name: 'Lan' }, externalId: 'room-m1', text: '@bot báo cáo', mentionsBot: true, at: h.now() } })
  fail = new MemberApiError('INTERNAL', 'API chưa chạy')
  await expect(mention()).rejects.toThrow()
  fail = null
  expect(await mention()).toBe('scheduled')
  expect((await pending()).filter((r) => r.workflowId === wid)).toHaveLength(1)
})
