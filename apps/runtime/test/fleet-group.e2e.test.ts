import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { createGroup, groupMembers, recordDecision, schema } from '@aris/db'
import { startSubagentHarness } from './helpers/subagent-harness.ts'

// Tạo và sửa nhóm chat qua tool fleet: thẻ duyệt liệt kê thành viên, chỉ áp dụng đúng nội dung đã duyệt.
let h: Awaited<ReturnType<typeof startSubagentHarness>>
const runId = 'g1', runId3 = 'g3'
let gId = ''

const approve = (tool: string, toolCallId: string, plan: Record<string, unknown>, botId = 'b1', run = runId) => h.db.transaction((tx) => recordDecision(tx, h.master, {
  spaceId: 's1', botId, runId: run, toolCallId, tool, verdict: 'allow', source: 'user', decidedBy: 'u1', decidedAt: new Date(), summary: JSON.stringify(plan),
}))
const apply = (toolCallId: string, call: string) => h.rt.fleet.handleCall('space:s1', { type: 'computer.call', callId: 'a', botId: 'b1', runId, tool: call, args: { toolCallId } } as never)
const ids = async (groupId: string) => (await h.db.transaction((tx) => groupMembers(tx, groupId))).map((m) => m.botId)
const bot = (id: string, name: string, extra: Record<string, unknown> = {}) => h.db.insert(schema.bot).values({ id, orgId: 'o1', spaceId: 's1', ownerId: 'u1', name, modelProvider: 'c1', modelId: 'mock-a', ...extra } as never)

beforeAll(async () => {
  h = await startSubagentHarness()
  await h.db.update(schema.bot).set({ fleetEnabled: true, name: 'An' }).where(eq(schema.bot.id, 'b1'))
  await h.db.insert(schema.user).values({ id: 'u2', name: 'U2', email: 'u2@x.vn' })
  await bot('b2', 'Binh'); await bot('b3', 'Cam')
  await bot('b4', 'Khác chủ', { ownerId: 'u2' })
  await bot('b5', 'CLI', { engine: 'agent' })
  await bot('b6', 'Dung')
  for (let i = 7; i <= 16; i++) await bot(`b${i}`, `Bot${i}`)
  await h.db.insert(schema.run).values({ id: runId, orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', status: 'completed' })
})
afterAll(async () => { await h?.close() })
// Mỗi test tự dựng lại trạng thái: không có nhóm nào, các bot về chủ và trạng thái ban đầu.
beforeEach(async () => {
  await h.db.delete(schema.groupMember)
  await h.db.delete(schema.botGroup)
  await h.db.update(schema.bot).set({ archivedAt: null })
  await h.db.update(schema.bot).set({ ownerId: 'u2' }).where(eq(schema.bot.id, 'b4'))
  gId = ''
})
/** Mặc định: nhóm 'Đội A' gồm Binh (chính), An, Cam. */
const seedGroup = async (name = 'Đội A', botIds = ['b2', 'b1', 'b3']) => {
  const made = await h.db.transaction((tx) => createGroup(tx, { orgId: 'o1', spaceId: 's1', name, createdBy: 'u1', botIds }))
  gId = made.groupId
}

test('create_group: thẻ liệt kê đủ thành viên, duyệt thì tạo nhóm có bot gọi và bot chính đúng', async () => {
  const preview = JSON.parse(await h.rt.fleet.preview('b1', runId, 'create_group', { name: 'Đội A', bots: ['Binh', 'Cam'], main: 'Binh' }))
  expect(preview).toMatchObject({ action: 'group-create', name: 'Đội A', main: 'Binh' })
  expect(preview.members.map((m: { name: string }) => m.name)).toEqual(['An', 'Binh', 'Cam'])
  await approve('create_group', 'tc1', preview)
  const out = await apply('tc1', 'fleet.createGroup')
  expect(out.ok).toBe(true)
  // Kết quả nói rõ bot gọi cũng là thành viên và cả nhóm đọc chung một luồng: bot từng kể thiếu chính mình và nói các bot không thấy tin của nhau.
  const res = JSON.parse(out.text)
  expect(res).toMatchObject({ name: 'Đội A', members: ['An (bạn)', 'Binh', 'Cam'], main: 'Binh' })
  expect(res.note).toBe('Đã tạo nhóm "Đội A" gồm An (bạn), Binh, Cam; bot chính là Binh. Mọi thành viên cùng đọc một luồng nhóm nên thấy tin của nhau; bộ nhớ, tệp và máy vẫn riêng từng bot. Người dùng mở nhóm để nhắn.')
  const [g] = await h.db.select().from(schema.botGroup).where(eq(schema.botGroup.name, 'Đội A'))
  gId = g!.id
  expect(g?.mainBotId).toBe('b2')
  expect(await ids(g!.id)).toEqual(['b2', 'b1', 'b3'])
})
test('áp dụng lần hai không tạo nhóm thứ hai', async () => {
  const preview = JSON.parse(await h.rt.fleet.preview('b1', runId, 'create_group', { name: 'Đội A', bots: ['Binh', 'Cam'], main: 'Binh' }))
  await approve('create_group', 'tc1b', preview)
  expect((await apply('tc1b', 'fleet.createGroup')).ok).toBe(true)
  const again = await apply('tc1b', 'fleet.createGroup')
  expect(again.ok).toBe(true)
  expect(JSON.parse(again.text)).toMatchObject({ repeat: true })
  expect((await h.db.select().from(schema.botGroup).where(eq(schema.botGroup.name, 'Đội A'))).length).toBe(1)
})
test('từ chối: bot khác chủ, bot CLI, tên không có, quá 10 bot, thiếu bot, bot chính ngoài nhóm', async () => {
  for (const [bots, msg] of [[['Khác chủ'], 'cùng chủ'], [['CLI'], 'CLI'], [['Không có'], 'không có bot']] as const)
    await expect(h.rt.fleet.preview('b1', runId, 'create_group', { name: 'x', bots })).rejects.toThrow(msg)
  const many = Array.from({ length: 10 }, (_, i) => `Bot${i + 7}`)
  await expect(h.rt.fleet.preview('b1', runId, 'create_group', { name: 'x', bots: many })).rejects.toThrow('2–10')
  await expect(h.rt.fleet.preview('b1', runId, 'create_group', { name: 'x', bots: [] })).rejects.toThrow('2–10')
  await expect(h.rt.fleet.preview('b1', runId, 'create_group', { name: 'x', bots: ['Binh'], main: 'Dung' })).rejects.toThrow('Bot chính')
  await expect(h.rt.fleet.preview('b1', runId, 'create_group', { name: '  ', bots: ['Binh'] })).rejects.toThrow('tên nhóm')
})
test('fleet tắt hoặc lượt do bot giao: bị chặn ở cửa duyệt như tool fleet khác', async () => {
  expect(await h.rt.fleet.authorize('b6', [{ trigger: 'user' }])).toContain('fleet đang tắt')
  expect(await h.rt.fleet.authorize('b1', [{ trigger: 'bot_message' }])).toContain('lượt người dùng bắt đầu')
})
test('update_group: chỉ sửa nhóm mình là thành viên, thẻ ghi rõ thêm và bớt, áp dụng thì báo thay đổi', async () => {
  await seedGroup()
  const changed = vi.spyOn(h.rt.groups, 'changed')
  const preview = JSON.parse(await h.rt.fleet.preview('b1', runId, 'update_group', { group: 'Đội A', remove: ['Cam'] }))
  expect(preview).toMatchObject({ action: 'group-update', group: 'Đội A', removed: ['Cam'], added: [] })
  await approve('update_group', 'tc2', preview)
  expect((await apply('tc2', 'fleet.updateGroup')).ok).toBe(true)
  expect(await ids(gId)).toEqual(['b2', 'b1'])
  expect(changed).toHaveBeenCalledWith({ threadId: preview.threadId, removed: ['b3'] })
  // Áp dụng lần hai không báo lại.
  changed.mockClear()
  expect(JSON.parse((await apply('tc2', 'fleet.updateGroup')).text)).toMatchObject({ repeat: true })
  expect(changed).not.toHaveBeenCalled()
  await expect(h.rt.fleet.preview('b3', runId3, 'update_group', { group: 'Đội A', name: 'y' })).rejects.toThrow('thành viên')
  changed.mockRestore()
})
test('update_group: thêm bot, đổi bot chính và tên; bot chính phải còn trong nhóm', async () => {
  await seedGroup('Đội A', ['b2', 'b1'])
  await expect(h.rt.fleet.preview('b1', runId, 'update_group', { group: 'Đội A', main: 'Dung' })).rejects.toThrow('Bot chính')
  await expect(h.rt.fleet.preview('b1', runId, 'update_group', { group: 'Đội A', add: ['Khác chủ'] })).rejects.toThrow('cùng chủ')
  await expect(h.rt.fleet.preview('b1', runId, 'update_group', { group: 'Đội A', remove: ['Cam'] })).rejects.toThrow('không ở trong nhóm')
  const preview = JSON.parse(await h.rt.fleet.preview('b1', runId, 'update_group', { group: 'Đội A', name: 'Đội B', add: ['Cam'], main: 'Cam' }))
  expect(preview).toMatchObject({ added: ['Cam'], removed: [], name: 'Đội B', main: 'Cam' })
  await approve('update_group', 'tc3', preview)
  expect((await apply('tc3', 'fleet.updateGroup')).ok).toBe(true)
  const [g] = await h.db.select().from(schema.botGroup).where(eq(schema.botGroup.id, gId))
  expect(g).toMatchObject({ name: 'Đội B', mainBotId: 'b3' })
  expect(await ids(gId)).toEqual(['b2', 'b1', 'b3'])
})
test('update_group: không gỡ được bot khác chủ; thành viên cũ khác chủ nằm trong add không báo lỗi', async () => {
  await seedGroup('Đội B')
  // Bot khác chủ vào nhóm bằng đường khác (người có quyền thêm qua API).
  await h.db.insert(schema.groupMember).values({ groupId: gId, orgId: 'o1', spaceId: 's1', botId: 'b4', position: 50 })
  await expect(h.rt.fleet.preview('b1', runId, 'update_group', { group: 'Đội B', remove: ['Khác chủ'] })).rejects.toThrow('không gỡ được')
  const preview = JSON.parse(await h.rt.fleet.preview('b1', runId, 'update_group', { group: 'Đội B', add: ['Khác chủ'], name: 'Đội C' }))
  expect(preview).toMatchObject({ added: [], addIds: [], removed: [] })
  // Thẻ duyệt lúc bot còn cùng chủ, đổi chủ trước khi áp dụng: từ chối, nhóm không đổi.
  await h.db.update(schema.bot).set({ ownerId: 'u1' }).where(eq(schema.bot.id, 'b4'))
  const plan = JSON.parse(await h.rt.fleet.preview('b1', runId, 'update_group', { group: 'Đội B', remove: ['Khác chủ'] }))
  await approve('update_group', 'tc4', plan)
  await h.db.update(schema.bot).set({ ownerId: 'u2' }).where(eq(schema.bot.id, 'b4'))
  const out = await apply('tc4', 'fleet.updateGroup')
  expect(out.ok).toBe(false)
  expect(out.text).toContain('cùng chủ')
  expect(await ids(gId)).toEqual(['b2', 'b1', 'b3', 'b4'])
})
test('update_group: áp dụng kiểm lại bot thêm đã lưu trữ, nhóm đã lưu trữ, bot gọi đã rời nhóm', async () => {
  await seedGroup('Đội B')
  const before = await ids(gId)
  const plan = JSON.parse(await h.rt.fleet.preview('b1', runId, 'update_group', { group: 'Đội B', add: ['Dung'] }))
  const cases: Array<[string, () => Promise<unknown>, () => Promise<unknown>]> = [
    ['lưu trữ', () => h.db.update(schema.bot).set({ archivedAt: new Date() }).where(eq(schema.bot.id, 'b6')), () => h.db.update(schema.bot).set({ archivedAt: null }).where(eq(schema.bot.id, 'b6'))],
    ['lưu trữ', () => h.db.update(schema.botGroup).set({ archivedAt: new Date() }).where(eq(schema.botGroup.id, gId)), () => h.db.update(schema.botGroup).set({ archivedAt: null }).where(eq(schema.botGroup.id, gId))],
    ['thành viên', () => h.db.update(schema.groupMember).set({ removedAt: new Date() }).where(eq(schema.groupMember.botId, 'b1')), () => h.db.update(schema.groupMember).set({ removedAt: null }).where(eq(schema.groupMember.botId, 'b1'))],
  ]
  for (const [i, [msg, change, undo]] of cases.entries()) {
    await approve('update_group', `tc-lai-${i}`, plan)
    await change()
    const out = await apply(`tc-lai-${i}`, 'fleet.updateGroup')
    await undo()
    expect(out.ok).toBe(false)
    expect(out.text).toContain(msg)
    expect(await ids(gId)).toEqual(before)
  }
})

test('update_group không đổi gì: lỗi BAD_PARAMS, không có thẻ', async () => {
  await seedGroup()
  await expect(h.rt.fleet.preview('b1', runId, 'update_group', { group: 'Đội A' })).rejects.toThrow('Không có gì để sửa: đổi tên, đổi bot chính, thêm hay gỡ bot.')
  // Đổi tên trùng tên cũ, thêm bot đã ở trong nhóm, bot chính không đổi: đều không có gì để sửa.
  await expect(h.rt.fleet.preview('b1', runId, 'update_group', { group: 'Đội A', name: 'Đội A', add: ['Cam'] })).rejects.toThrow('Không có gì để sửa')
  await expect(h.rt.fleet.preview('b1', runId, 'update_group', { group: 'Đội A', main: 'Binh' })).rejects.toThrow('Không có gì để sửa')
})
test('thẻ update_group ghi bot chính cũ và mới', async () => {
  await seedGroup()
  const preview = JSON.parse(await h.rt.fleet.preview('b1', runId, 'update_group', { group: 'Đội A', main: 'Cam' }))
  expect(preview).toMatchObject({ action: 'group-update', main: 'Cam', mainId: 'b3', mainBefore: 'Binh' })
  const rename = JSON.parse(await h.rt.fleet.preview('b1', runId, 'update_group', { group: 'Đội A', name: 'Đội C' }))
  expect(rename).not.toHaveProperty('main')
  expect(rename).not.toHaveProperty('mainBefore')
})
