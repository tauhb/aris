// GĐ 3 đợt 2: người nhận thêm, người duyệt thay, quyền routine qua RPC.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { addRecipients, addRoutinePermit, appendMessage, ensureBotThread, permitKeyHash, readMessage, schema, updateMessageBlocks } from '@aris/db'
import { rpcClient, seedCredential, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi, a: ReturnType<typeof rpcClient>, b: ReturnType<typeof rpcClient>, c: ReturnType<typeof rpcClient>
let aId: string, bId: string, spaceId: string, botId: string, orgId: string, card: string
const sys = () => api.deps.systemDb
const master = () => api.deps.env.masterKey

beforeAll(async () => {
  api = await startTestApi()
  a = rpcClient(api, await api.signUp('a@anphat.vn', 'Minh Anh'))
  const me = await a.me.get(); orgId = me.org.id; aId = me.user.id
  spaceId = (await a.spaces.create({ name: 'Kế toán' })).id
  await seedCredential(api, { id: 'cred-1', orgId, ownerId: aId, models: ['m-1'] })
  botId = (await a.bots.create({ spaceId, name: 'Tín' })).id
  const join = async (email: string, name: string) => {
    await a.members.invite({ email, role: 'member' })
    const x = rpcClient(api, await api.signUp(email, name))
    const id = (await x.me.get()).user.id
    await a.spaces.addMembers({ spaceId, userIds: [id], role: 'member' })
    return { x, id }
  }
  const second = await join('b@anphat.vn', 'Bảo'); b = second.x; bId = second.id
  c = (await join('c@anphat.vn', 'Cúc')).x
  const threadId = (await sys().transaction((tx) => ensureBotThread(tx, { botId, userId: aId }))).id
  card = (await sys().transaction((tx) => appendMessage(tx, master(), { threadId, role: 'bot', blocks: [
    { type: 'text', text: 'chuyện riêng không được lộ' }, { type: 'card', card: { kind: 'tool-approval', id: 'c1', botId, tool: 'write_file', summary: 'Ghi báo giá', state: 'waiting', routinePermit: { routineName: 'kín' } } },
  ] as never }))).id
  await sys().transaction((tx) => addRecipients(tx, { messageId: card, userIds: [bId], reason: 'delegate', forUserId: aId }))
})
afterAll(async () => { await api?.close() })

describe('người duyệt thay trong "Chờ bạn"', () => {
  it('thấy đúng nội dung thẻ, không có cuộc chat; đếm khớp; người khác không thấy', async () => {
    const r = await b.waiting.list({})
    expect(r.cards).toEqual([expect.objectContaining({ messageId: card, role: 'delegate', forName: 'Minh Anh', threadId: '', place: { kind: 'private', name: '', link: null }, botName: 'Tín' })])
    expect(r.cards[0]!.card).toEqual({ kind: 'tool-approval', id: 'c1', botId, tool: 'write_file', summary: 'Ghi báo giá', state: 'waiting' })
    expect(JSON.stringify(r)).not.toContain('không được lộ')
    expect(await b.waiting.count()).toEqual({ count: 1 })
    expect((await c.waiting.list({})).cards).toEqual([])
    expect((await b.today.overview()).cards).toEqual([])
    expect((await a.waiting.list({})).cards[0]).toMatchObject({ role: 'assignee', forName: null })
  })

  it('đã xử lý rồi thì B mở từ thông báo thấy tên người xử lý', async () => {
    await sys().transaction(async (tx) => {
      const msg = (await readMessage(tx, master(), card))!
      await updateMessageBlocks(tx, master(), { messageId: card, blocks: msg.blocks.map((x) => (x.type === 'card' ? { type: 'card', card: { ...x.card, state: 'allowed', decidedBy: aId } } : x)) })
    })
    const r = await b.waiting.list({ card })
    expect(r.cards).toEqual([])
    expect(r.focus).toEqual({ by: 'Minh Anh' })
    expect((await c.waiting.list({ card })).focus).toEqual({ by: null })
  })
})

describe('uỷ quyền duyệt', () => {
  const base = { onReminder: true, includeCritical: false }
  it('chỉ đặt của chính mình, người trong space khác mình, đủ hai ngày đúng thứ tự', async () => {
    const got = await a.approvals.delegate.get({ spaceId })
    expect(got.delegate).toBeNull()
    expect(got.members.map((m) => m.name).sort()).toEqual(['Bảo', 'Cúc'])
    await expect(a.approvals.delegate.set({ spaceId, toUserId: aId, ...base })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
    await expect(a.approvals.delegate.set({ spaceId, toUserId: 'người-ngoài', ...base })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
    await expect(a.approvals.delegate.set({ spaceId, toUserId: bId, awayFrom: '2027-02-02', awayUntil: '2027-02-01', ...base })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
    await expect(a.approvals.delegate.set({ spaceId, toUserId: bId, awayFrom: '2027-02-02', ...base })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
    expect((await a.approvals.delegate.set({ spaceId, toUserId: bId, ...base })).delegate).toMatchObject({ toName: 'Bảo', includeCritical: false })
    expect((await b.approvals.delegate.get({ spaceId })).delegate).toBeNull()
    await a.approvals.delegate.remove({ spaceId })
    expect((await a.approvals.delegate.get({ spaceId })).delegate).toBeNull()
  })
})

describe('quyền duyệt trước của routine', () => {
  it('liệt kê, gỡ, duyệt lại đúng epoch; thành viên không điều khiển bot không đụng được', async () => {
    const routine = await a.routines.create({ botId, name: 'Sáng', instruction: 'gửi báo cáo', trigger: { kind: 'schedule', every: 'day', at: '08:00' } })
    const routineId = routine.routine.id
    await sys().transaction(async (tx) => {
      for (const [tool, key] of [['shell', 'k1'], ['use_tool', 'k2']]) {
        await addRoutinePermit(tx, master(), { routineId, tool: tool!, permitKey: await permitKeyHash(tx, master(), { spaceId, routineId, key: key! }), label: key!, createdBy: aId, epoch: 0 })
      }
    })
    const list = await a.routines.permits.list({ routineId })
    expect(list.canManage).toBe(true)
    expect(list.items.map((x) => [x.label, x.createdByName, x.suspended]).sort()).toEqual([['k1', 'Minh Anh', false], ['k2', 'Minh Anh', false]])
    await expect(c.routines.permits.list({ routineId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(c.routines.permits.remove({ id: list.items[0]!.id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await a.routines.update({ id: routineId, instruction: 'việc khác' })
    const after = await a.routines.permits.list({ routineId })
    expect(after.items.every((x) => x.suspended)).toBe(true)
    const ids = after.items.map((x) => x.id)
    await expect(a.routines.permits.reapprove({ routineId, epoch: list.epoch, ids })).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(await a.routines.permits.reapprove({ routineId, epoch: after.epoch, ids })).toEqual({ count: 2 })
    await a.routines.permits.remove({ id: ids[0]! })
    expect((await a.routines.permits.list({ routineId })).items).toHaveLength(1)
    expect((await sys().select().from(schema.routinePermit).where(eq(schema.routinePermit.routineId, routineId)))).toHaveLength(1)
  })
})
