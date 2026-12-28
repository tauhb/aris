import { afterAll, beforeAll, expect, test } from 'vitest'
import { and, eq, isNull } from 'drizzle-orm'
import { createRoutine, putFile, saveSkill, schema, writeMemory } from '@aris/db'
import { rpcClient, runtimeCalls, seedCredential, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi
let a: ReturnType<typeof rpcClient>, c: ReturnType<typeof rpcClient>
let aId: string, orgId: string, spaceId: string
beforeAll(async () => {
  api = await startTestApi()
  a = rpcClient(api, await api.signUp('a@anphat.vn', 'Minh Anh'))
  const me = await a.me.get(); aId = me.user.id; orgId = me.org.id
  spaceId = (await a.spaces.create({ name: 'Kế toán' })).id
  await a.members.invite({ email: 'c@anphat.vn', role: 'member' })
  c = rpcClient(api, await api.signUp('c@anphat.vn', 'Bảo'))
  await api.deps.systemDb.insert(schema.spaceMember).values({ spaceId, userId: (await c.me.get()).user.id, orgId, role: 'member' })
})
afterAll(async () => { await api?.close() })

const sys = () => api.deps.systemDb
const master = () => api.deps.env.masterKey
const newBot = async (name: string) => (await a.bots.create({ spaceId, name, mascot: 'lam' })).id
const daily = (botId: string) => sys().transaction((tx) => createRoutine(tx, master(), { spaceId, botId, name: 'Tin sáng', instruction: 'Tóm tắt', trigger: { kind: 'schedule', every: 'day', at: '07:00' }, createdBy: `user:${aId}`, timezone: 'Asia/Ho_Chi_Minh' }))
const note = (botId: string, text: string) => sys().transaction((tx) => writeMemory(tx, master(), { spaceId, scope: 'bot', botId, userId: aId, by: `user:${aId}`, change: (i) => [...i, { id: `n${i.length}aa`.slice(0, 4), text }] }))

test('bots.list có canManage: chủ bot thì true, thành viên thường thì false', async () => {
  const id = await newBot('Quyền')
  expect((await a.bots.list({ spaceId })).find((b) => b.id === id)?.canManage).toBe(true)
  expect((await c.bots.list({ spaceId })).find((b) => b.id === id)?.canManage).toBe(false)
})

test('NC15b: bots.update đổi costReport (mặc định near_limit), giá trị lạ bị từ chối', async () => {
  const id = await newBot('Báo phí')
  expect((await a.bots.list({ spaceId })).find((b) => b.id === id)?.costReport).toBe('near_limit')
  expect((await a.bots.update({ id, patch: { costReport: 'always' } })).costReport).toBe('always')
  expect((await a.bots.list({ spaceId })).find((b) => b.id === id)?.costReport).toBe('always')
  await expect(a.bots.update({ id, patch: { costReport: 'luon' } as never })).rejects.toBeTruthy()
})

test('lưu trữ: ẩn khỏi danh sách, giữ ghi chú, lịch tạm dừng; chỉ chủ hoặc quản trị; báo runtime dừng', async () => {
  const id = await newBot('Bin')
  await note(id, 'Khách An Phát nợ 128 triệu.')
  const r = await daily(id)
  await expect(c.bots.archive({ id })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  // Nút Dừng chỉ dừng đúng phiên của thread, không mang phạm vi cả bot.
  await a.threads.stop({ botId: id })
  expect(runtimeCalls(api)).toContainEqual(['cancel', id])
  await a.bots.archive({ id })
  expect((await a.bots.list({ spaceId })).map((b) => b.id)).not.toContain(id)
  expect((await a.memory.get({ scope: 'bot', botId: id })).items).toHaveLength(1)
  const [row] = await sys().select().from(schema.routine).where(eq(schema.routine.id, r.id))
  expect(row).toMatchObject({ enabled: false, nextRunAt: null, archivedAt: null })
  // Lưu trữ dừng phiên riêng của mọi người với bot, không chỉ thread của chủ bot.
  expect(runtimeCalls(api)).toContainEqual(['cancel', { botId: id, all: true }])
  expect(runtimeCalls(api)).toContainEqual(['internal groups/stop-bot', { botId: id }])
  const list = await a.bots.listArchived({ spaceId })
  expect(list.find((b) => b.id === id)).toMatchObject({ name: 'Bin', pausedRoutines: 1, groups: [], canEdit: true })
})

test('bot lưu trữ: không nhận tin, không bật được lịch', async () => {
  const id = await newBot('Ngủ')
  const r = await daily(id)
  await a.bots.archive({ id })
  await expect(a.threads.send({ botId: id, text: 'chào', clientNonce: crypto.randomUUID() })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' })
  await expect(a.routines.setEnabled({ id: r.id, enabled: true })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await expect(a.routines.runNow({ id: r.id })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Bot đang lưu trữ, khôi phục bot trước khi bật lịch.' })
  await expect(a.routines.create({ botId: id, name: 'Mới', instruction: 'x', trigger: { kind: 'schedule', every: 'day', at: '08:00' }, timezone: 'Asia/Ho_Chi_Minh' }))
    .rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Bot đang lưu trữ, khôi phục bot trước khi bật lịch.' })
})

test('khôi phục: hiện lại, lịch vẫn tạm dừng, trùng tên thì thêm số', async () => {
  const id = await newBot('Hà')
  await daily(id)
  await a.bots.archive({ id })
  await newBot('Hà')
  expect(await a.bots.restore({ id })).toEqual({ name: 'Hà (2)' })
  const b = (await a.bots.list({ spaceId })).find((x) => x.id === id)
  expect(b?.name).toBe('Hà (2)')
  const rs = await sys().select().from(schema.routine).where(eq(schema.routine.botId, id))
  expect(rs.every((x) => !x.enabled && x.nextRunAt === null)).toBe(true)
  await expect(a.bots.restore({ id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('không lưu trữ, không xoá được Aris', async () => {
  const { arisBotId } = await a.onboarding.get()
  await expect(a.bots.archive({ id: arisBotId })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' })
  await expect(a.bots.remove({ id: arisBotId, memory: 'delete' })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' })
})

test('xoá hẳn: mất khỏi mọi danh sách, thủ tục theo id trả NOT_FOUND, rời nhóm, chat riêng và tệp mất, báo runtime dọn', async () => {
  const id = await newBot('Tín'), peer = await newBot('Mai'), third = await newBot('Lan')
  const g = await a.groups.create({ spaceId, name: 'Sổ', botIds: [id, peer, third] })
  await sys().transaction((tx) => putFile(tx, master(), { botId: id, name: 'a.txt', mime: 'text/plain', data: Buffer.from('x'), createdBy: aId }))
  await note(id, 'Ghi chú sẽ chuyển.')
  await a.bots.remove({ id, memory: 'move' })
  expect((await a.memory.get({ scope: 'shared', spaceId })).items.map((i) => i.text)).toContain('Ghi chú sẽ chuyển.')
  expect((await a.bots.list({ spaceId })).map((b) => b.id)).not.toContain(id)
  expect((await a.bots.listArchived({ spaceId })).map((b) => b.id)).not.toContain(id)
  await expect(a.memory.get({ scope: 'bot', botId: id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(a.bots.update({ id, patch: { description: 'x' } })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(a.bots.restore({ id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect((await a.groups.get({ id: g.id })).members.map((m) => m.botId)).toEqual([peer, third])
  expect(await sys().select().from(schema.thread).where(eq(schema.thread.botId, id))).toEqual([])
  expect(await sys().select().from(schema.file).where(eq(schema.file.botId, id))).toEqual([])
  expect(runtimeCalls(api)).toContainEqual(['internal bots/purge', { botId: id }])
  expect(runtimeCalls(api)).toContainEqual(['internal groups/changed', { threadId: g.threadId, removed: [id] }])
  // Phòng khi bots/purge lỗi: lượt riêng (của mọi người) hay nhóm đang chạy vẫn bị dừng.
  expect(runtimeCalls(api)).toContainEqual(['cancel', { botId: id, all: true }])
})

test('xoá hẳn bot đang lưu trữ; thành viên thường không xoá được', async () => {
  const id = await newBot('Cũ')
  await a.bots.archive({ id })
  await expect(c.bots.remove({ id, memory: 'delete' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await a.bots.remove({ id, memory: 'delete' })
  expect((await a.bots.listArchived({ spaceId })).map((b) => b.id)).not.toContain(id)
  const [row] = await sys().select().from(schema.bot).where(and(eq(schema.bot.id, id), isNull(schema.bot.deletedAt)))
  expect(row).toBeUndefined()
})

test('nhân bản chép cấu hình, lịch tạm dừng; không chép lịch sử, máy, fleet, cha, nhóm; ghi chú chỉ khi tick', async () => {
  await seedCredential(api, { id: 'cred-nb', orgId, ownerId: aId, models: ['m1', 'm2'] })
  const id = await newBot('Bin')
  const parent = await newBot('Cha')
  await a.bots.update({ id, patch: { instructions: 'Theo dõi công nợ.', description: 'Tin sáng', thinking: 'high', fleetEnabled: true } })
  await a.bots.setModels({ id, chain: [{ credentialId: 'cred-nb', modelId: 'm1' }, { credentialId: 'cred-nb', modelId: 'm2' }] })
  await a.approvals.setMode({ botId: id, mode: 'auto' })
  await sys().update(schema.bot).set({ createdByBotId: parent, disabledTools: ['web_search'] }).where(eq(schema.bot.id, id))
  const sk = await sys().transaction((tx) => saveSkill(tx, master(), { spaceId, ownerUserId: aId, name: 'doi-soat', description: 'Đối soát', body: '# Đối soát', source: 'manual' }))
  await sys().insert(schema.skillBot).values({ skillId: sk.id, botId: id, orgId })
  await daily(id)
  await note(id, 'Khách An Phát nợ 128 triệu.')
  await a.threads.send({ botId: id, text: 'tin cũ', clientNonce: crypto.randomUUID() }).catch(() => {})

  expect(await a.bots.copyInfo({ id })).toEqual({ copyName: 'Bin (bản sao)', notes: 1, skills: 1, routines: 1, skippedRoutines: 0 })
  const copy = await a.bots.duplicate({ id, withMemory: false })
  expect(copy.skippedRoutines).toBe(0)
  expect(copy).toMatchObject({ name: 'Bin (bản sao)', instructions: 'Theo dõi công nợ.', description: 'Tin sáng', thinking: 'high', approvalMode: 'auto', fleetEnabled: false, linked: false, modelProvider: 'cred-nb', modelId: 'm1' })
  expect((await a.bots.models({ id: copy.id })).chain.map((e) => e.modelId)).toEqual(['m1', 'm2'])
  const [row] = await sys().select().from(schema.bot).where(eq(schema.bot.id, copy.id))
  expect(row).toMatchObject({ ownerId: aId, createdByBotId: null, computerId: null, disabledTools: ['web_search'] })
  expect(await sys().select().from(schema.skillBot).where(eq(schema.skillBot.botId, copy.id))).toHaveLength(1)
  const rs = await sys().select().from(schema.routine).where(eq(schema.routine.botId, copy.id))
  expect(rs).toHaveLength(1); expect(rs[0]).toMatchObject({ enabled: false, nextRunAt: null, createdBy: `user:${aId}` })
  expect((await a.memory.get({ scope: 'bot', botId: copy.id })).items).toEqual([])
  const [th] = await sys().select().from(schema.thread).where(eq(schema.thread.botId, copy.id))
  expect(await sys().select().from(schema.message).where(eq(schema.message.threadId, th!.id))).toEqual([])

  const second = await a.bots.duplicate({ id, withMemory: true })
  expect(second.name).toBe('Bin (bản sao 2)')
  const third = await a.bots.duplicate({ id: second.id, withMemory: false })
  expect(third.name).toBe('Bin (bản sao 3)')
  expect((await a.bots.copyInfo({ id: copy.id })).copyName).toBe('Bin (bản sao 4)')
  expect((await a.memory.get({ scope: 'bot', botId: second.id })).items.map((i) => i.text)).toEqual(['Khách An Phát nợ 128 triệu.'])
  await expect(a.bots.duplicate({ id, name: 'Bin', withMemory: false })).rejects.toMatchObject({ code: 'CONFLICT' })
  await expect(c.bots.duplicate({ id, withMemory: false })).rejects.toMatchObject({ code: 'FORBIDDEN' })
})

test('nhân bản bot đang lưu trữ được; bot CLI giữ engine nhưng chưa gắn máy', async () => {
  const id = await newBot('Máy')
  await sys().update(schema.bot).set({ engine: 'agent', agent: 'codex', agentModel: 'gpt-5' }).where(eq(schema.bot.id, id))
  await a.bots.archive({ id })
  const copy = await a.bots.duplicate({ id, withMemory: false })
  expect(copy).toMatchObject({ engine: 'agent', agent: 'codex', agentComputerId: null, agentModel: 'gpt-5' })
  expect((await a.bots.list({ spaceId })).map((b) => b.id)).toContain(copy.id)
})

test('lịch một lần đã quá giờ: copyInfo chỉ đếm lịch sẽ chép, duplicate báo số lịch bỏ', async () => {
  const id = await newBot('Nhắc việc')
  await daily(id)
  const once = await sys().transaction((tx) => createRoutine(tx, master(), { spaceId, botId: id, name: 'Một lần', instruction: 'Nhắc', trigger: { kind: 'once', at: new Date(Date.now() + 3600_000).toISOString() }, createdBy: `user:${aId}`, timezone: 'Asia/Ho_Chi_Minh' }))
  await sys().update(schema.routine).set({ trigger: { kind: 'once', at: new Date(Date.now() - 3600_000).toISOString() } }).where(eq(schema.routine.id, once.id))
  expect(await a.bots.copyInfo({ id })).toMatchObject({ routines: 1, skippedRoutines: 1 })
  const copy = await a.bots.duplicate({ id, withMemory: false })
  expect(copy.skippedRoutines).toBe(1)
  expect(await sys().select().from(schema.routine).where(eq(schema.routine.botId, copy.id))).toHaveLength(1)
})
