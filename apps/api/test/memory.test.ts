import { afterAll, beforeAll, expect, test } from 'vitest'
import { and, eq } from 'drizzle-orm'
import { notifyIn, readMemory, schema, upsertOpenWork, writeMemory } from '@aris/db'
import { rpcClient, runtimeCalls, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi
let a: ReturnType<typeof rpcClient>, b: ReturnType<typeof rpcClient>, c: ReturnType<typeof rpcClient>, e: ReturnType<typeof rpcClient>
let aId: string, cId: string, orgId: string, spaceId: string, aBot: string, cBot: string
beforeAll(async () => {
  api = await startTestApi()
  a = rpcClient(api, await api.signUp('a@anphat.vn', 'Minh Anh'))
  b = rpcClient(api, await api.signUp('b@khac.vn', 'Khác'))
  const me = await a.me.get(); aId = me.user.id; orgId = me.org.id
  const sys = api.deps.systemDb
  spaceId = (await a.spaces.create({ name: 'Phòng Kế toán' })).id
  aBot = (await a.bots.create({ spaceId, name: 'Kiểm Kho', mascot: 'lam' })).id
  await a.members.invite({ email: 'c@anphat.vn', role: 'member' })
  c = rpcClient(api, await api.signUp('c@anphat.vn', 'Bảo'))
  cId = (await c.me.get()).user.id
  await a.members.invite({ email: 'e@anphat.vn', role: 'member' })
  e = rpcClient(api, await api.signUp('e@anphat.vn', 'Chị Lan'))
  const eId = (await e.me.get()).user.id
  await sys.insert(schema.spaceMember).values([{ spaceId, userId: cId, orgId, role: 'member' }, { spaceId, userId: eId, orgId, role: 'admin' }])
  cBot = (await sys.insert(schema.bot).values({ orgId, spaceId, ownerId: cId, name: 'Thu Ngân', mascot: 'mai' }).returning())[0].id
  await sys.insert(schema.thread).values({ orgId, spaceId, botId: cBot })
})
afterAll(async () => { await api?.close() })

const botDoc = () => ({ scope: 'bot' as const, botId: aBot })
const sharedDoc = () => ({ scope: 'shared' as const, spaceId })

test('ghi chú riêng của bot: thành viên space thấy bot là có ghi chú riêng (rỗng) sửa được; tổ chức khác không thấy; báo runtime', async () => {
  const empty = await c.memory.get(botDoc())
  expect(empty).toMatchObject({ revision: 0, items: [], canEdit: true })
  await expect(b.memory.get(botDoc())).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(b.memory.update({ ...botDoc(), baseRevision: 0, items: [{ text: 'cướp' }] })).rejects.toMatchObject({ code: 'NOT_FOUND' })

  const r = await a.memory.update({ ...botDoc(), baseRevision: 0, items: [{ text: 'Kỳ chốt sổ là ngày 25 hằng tháng.' }] })
  expect(r.revision).toBe(1)
  expect(r.canEdit).toBe(true)
  expect(r.items[0]).toMatchObject({ text: 'Kỳ chốt sổ là ngày 25 hằng tháng.', by: { kind: 'user', id: aId, name: 'Minh Anh', me: true }, canEdit: true })
  expect(r.items[0]!.id).toMatch(/^[a-z0-9]{4}$/)
  expect(runtimeCalls(api)).toContainEqual(['memoryChanged', { spaceId, botId: aBot }])

  // Bot ghi thì hiện tên và linh vật của bot.
  await api.deps.systemDb.transaction((tx) => writeMemory(tx, api.deps.env.masterKey, { spaceId, scope: 'bot', botId: aBot, userId: aId, by: `bot:${aBot}`, change: (i) => [...i, { id: 'bao0', text: 'Báo cáo làm dạng bảng.' }] }))
  const seen = await a.memory.get(botDoc())
  expect(seen.items[1]).toMatchObject({ id: 'bao0', by: { kind: 'bot', id: aBot, name: 'Kiểm Kho', mascot: 'lam', me: false }, canEdit: true })
  // Ghi chú bot ghi cho chủ bot không lọt sang người khác.
  expect((await c.memory.get(botDoc())).items).toEqual([])

  const [th] = await api.deps.systemDb.select().from(schema.thread).where(eq(schema.thread.botId, aBot))
  const evs = await api.deps.systemDb.select().from(schema.event).where(and(eq(schema.event.threadId, th!.id), eq(schema.event.type, 'memory.revised')))
  expect(evs.length).toBeGreaterThan(0)
})

test('sửa với baseRevision cũ trả CONFLICT kèm revision mới nhất', async () => {
  const cur = await a.memory.get(botDoc())
  const err = await a.memory.update({ ...botDoc(), baseRevision: cur.revision - 1, items: [] }).catch((x) => x)
  expect(err).toMatchObject({ code: 'CONFLICT', data: { revision: cur.revision } })
  const ok = await a.memory.update({ ...botDoc(), baseRevision: cur.revision, items: cur.items.map((i) => ({ id: i.id, text: i.id === 'bao0' ? 'Báo cáo luôn làm dạng bảng.' : i.text })) })
  expect(ok.items.find((i) => i.id === 'bao0')).toMatchObject({ text: 'Báo cáo luôn làm dạng bảng.', by: { kind: 'user', id: aId } })
})

test('memory chung: thành viên xem và thêm; sửa hoặc xoá mục người khác cần owner/admin (hoặc chủ bot đã ghi)', async () => {
  await expect(b.memory.get(sharedDoc())).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await api.deps.systemDb.transaction(async (tx) => {
    await writeMemory(tx, api.deps.env.masterKey, { spaceId, scope: 'shared', by: `user:${aId}`, change: () => [{ id: 'gio0', text: 'Giờ làm việc 8h–17h30.' }] })
    await writeMemory(tx, api.deps.env.masterKey, { spaceId, scope: 'shared', by: `bot:${cBot}`, change: (i) => [...i, { id: 'mst0', text: 'Mã số thuế: 0312 456 789.' }] })
    await writeMemory(tx, api.deps.env.masterKey, { spaceId, scope: 'shared', by: `bot:${aBot}`, change: (i) => [...i, { id: 'kho0', text: 'Kho chính ở Bình Dương.' }] })
  })
  const s = await c.memory.get(sharedDoc())
  expect(s.canAdd).toBe(true)
  expect(s.items.map((i) => [i.id, i.canEdit])).toEqual([['gio0', false], ['mst0', true], ['kho0', false]])
  expect(s.last).toMatchObject({ by: { kind: 'bot', name: 'Kiểm Kho' } })

  const keep = s.items.map((i) => ({ id: i.id, text: i.text }))
  const added = await c.memory.update({ ...sharedDoc(), baseRevision: s.revision, items: [...keep, { text: 'Hoá đơn trên 20 triệu cần chị Lan duyệt.' }] })
  const mine = added.items.at(-1)!
  expect(mine).toMatchObject({ by: { kind: 'user', id: cId, me: true }, canEdit: true })
  expect(runtimeCalls(api)).toContainEqual(['memoryChanged', { spaceId, botId: undefined }])

  const without = (id: string, r = added) => r.items.filter((i) => i.id !== id).map((i) => ({ id: i.id, text: i.text }))
  await expect(c.memory.update({ ...sharedDoc(), baseRevision: added.revision, items: without('gio0') })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(c.memory.update({ ...sharedDoc(), baseRevision: added.revision, items: added.items.map((i) => ({ id: i.id, text: i.id === 'kho0' ? 'đổi' : i.text })) })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  const r2 = await c.memory.update({ ...sharedDoc(), baseRevision: added.revision, items: without('mst0') })
  const r3 = await e.memory.update({ ...sharedDoc(), baseRevision: r2.revision, items: without(mine.id, r2) })
  expect(r3.items.map((i) => i.id)).toEqual(['gio0', 'kho0'])
  expect((await e.memory.get(sharedDoc())).items.every((i) => i.canEdit)).toBe(true)
})

test('revisions liệt kê bản cũ; restore biến bản cũ thành revision mới', async () => {
  const cur = await a.memory.get(sharedDoc())
  const revs = await c.memory.revisions(sharedDoc())
  expect(revs[0]).toMatchObject({ revision: cur.revision, by: { kind: 'user', name: 'Chị Lan' } })
  const target = revs.find((r) => r.count === 4)!
  await expect(c.memory.restore({ ...sharedDoc(), revision: target.revision, baseRevision: cur.revision })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(a.memory.restore({ ...sharedDoc(), revision: target.revision, baseRevision: cur.revision - 1 })).rejects.toMatchObject({ code: 'CONFLICT' })
  const r = await a.memory.restore({ ...sharedDoc(), revision: target.revision, baseRevision: cur.revision })
  expect(r.revision).toBe(cur.revision + 1)
  expect(r.items).toHaveLength(4)
  expect(r.items.find((i) => i.id === 'mst0')).toMatchObject({ by: { kind: 'bot', name: 'Thu Ngân' } })
})

test('open work: thành viên xem; người có quyền control đánh dấu xong và xoá', async () => {
  const w = await api.deps.systemDb.transaction((tx) => upsertOpenWork(tx, api.deps.env.masterKey, { spaceId, botId: aBot, userId: aId, title: 'Đối soát hoá đơn tháng 10', note: 'Còn 3 hoá đơn' }))
  // Việc cũ chưa gắn người (trước NC21): thành viên xem vẫn thấy.
  await api.deps.systemDb.update(schema.openWork).set({ userId: null }).where(eq(schema.openWork.id, w.id))
  const list = await c.openWork.list({ botId: aBot })
  expect(list).toMatchObject({ canEdit: false, items: [{ id: w.id, title: 'Đối soát hoá đơn tháng 10', note: 'Còn 3 hoá đơn', state: 'open' }] })
  await expect(c.openWork.update({ botId: aBot, id: w.id, state: 'done' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(b.openWork.list({ botId: aBot })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await a.openWork.update({ botId: aBot, id: w.id, state: 'done' })
  expect((await a.openWork.list({ botId: aBot })).items[0]).toMatchObject({ state: 'done' })
  expect(runtimeCalls(api).filter(([k]) => k === 'memoryChanged').at(-1)).toEqual(['memoryChanged', { spaceId, botId: aBot }])
  await expect(c.openWork.delete({ botId: aBot, id: w.id })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await a.openWork.delete({ botId: aBot, id: w.id })
  expect((await a.openWork.list({ botId: aBot })).items).toEqual([])
})

test('ghi chú riêng của bot tách theo người: mỗi người xem và sửa của mình', async () => {
  await a.memory.update({ ...botDoc(), baseRevision: (await a.memory.get(botDoc())).revision, items: [{ text: 'Chủ: chốt sổ ngày 25' }] })
  const cView = await c.memory.get(botDoc())
  expect(cView.items).toEqual([])
  expect(cView.canEdit).toBe(true)
  const revised = async (threadId: string) => (await api.deps.systemDb.select().from(schema.event).where(and(eq(schema.event.threadId, threadId), eq(schema.event.type, 'memory.revised')))).length
  const { threadId: aThread } = await a.threads.history({ botId: aBot }), { threadId: cThread } = await c.threads.history({ botId: aBot })
  const aBefore = await revised(aThread)
  await c.memory.update({ ...botDoc(), baseRevision: cView.revision, items: [{ text: 'Thành viên: báo cáo thứ Hai' }] })
  // Báo đổi ghi chú chỉ vào thread của người sửa.
  expect(await revised(cThread)).toBe(1)
  expect(await revised(aThread)).toBe(aBefore)
  expect((await a.memory.get(botDoc())).items.map((i) => i.text)).toEqual(['Chủ: chốt sổ ngày 25'])
  expect((await c.memory.get(botDoc())).items.map((i) => i.text)).toEqual(['Thành viên: báo cáo thứ Hai'])
  // Quản trị space cũng chỉ thấy ghi chú riêng của chính mình.
  expect((await e.memory.get(botDoc())).items).toEqual([])
})

test('thành viên sửa được ghi chú của mình nhưng vẫn không xoá được bot', async () => {
  await expect(c.bots.remove({ id: botDoc().botId!, memory: 'delete' })).rejects.toMatchObject({ code: 'FORBIDDEN', message: 'Cần là chủ bot hoặc quản trị space để xoá bot' })
})

test('xoá bot: chuyển ghi chú vào memory chung hoặc xoá luôn; cần quyền control', async () => {
  const notes = (await a.memory.get(botDoc())).items
  expect(notes.map((i) => i.text)).toEqual(['Chủ: chốt sổ ngày 25'])
  await expect(c.bots.remove({ id: aBot, memory: 'move' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  const before = await a.memory.get(sharedDoc())
  await a.bots.remove({ id: aBot, memory: 'move' })
  expect((await a.bots.list({ spaceId })).map((x) => x.id)).not.toContain(aBot)
  const after = await a.memory.get(sharedDoc())
  expect(after.revision).toBe(before.revision + 1)
  // Chỉ ghi chú của người xoá (chủ bot) được chuyển; ghi chú riêng của c mất theo bot.
  expect(after.items.at(-1)).toMatchObject({ text: 'Chủ: chốt sổ ngày 25', by: { kind: 'user', id: aId } })
  expect(after.items.map((i) => i.text)).not.toContain('Thành viên: báo cáo thứ Hai')
  expect(await api.deps.systemDb.select().from(schema.memoryDocument).where(eq(schema.memoryDocument.botId, aBot))).toEqual([])
  expect(runtimeCalls(api)).toContainEqual(['internal bots/purge', { botId: aBot }])

  // "Xoá luôn": ghi chú của bot bị xoá, memory chung giữ nguyên.
  await api.deps.systemDb.transaction((tx) => writeMemory(tx, api.deps.env.masterKey, { spaceId, scope: 'bot', botId: cBot, userId: cId, by: `bot:${cBot}`, change: () => [{ id: 'tn00', text: 'Quỹ tiền mặt kiểm hằng ngày.' }] }))
  await c.bots.remove({ id: cBot, memory: 'delete' })
  expect((await a.memory.get(sharedDoc())).revision).toBe(after.revision)
  expect(await api.deps.systemDb.transaction((tx) => readMemory(tx, api.deps.env.masterKey, { spaceId, scope: 'bot', botId: cBot, userId: cId }))).toEqual({ revision: 0, items: [], forgotten: [] })
})

test('quản trị (không phải chủ bot) xoá bot với chuyển ghi chú: chỉ chuyển ghi chú của chính quản trị, của chủ bot mất theo bot', async () => {
  const bot2 = (await a.bots.create({ spaceId, name: 'Đối Soát', mascot: 'lam' })).id
  const doc = { scope: 'bot' as const, botId: bot2 }
  await a.memory.update({ ...doc, baseRevision: 0, items: [{ text: 'Chủ: đối soát thứ Sáu' }] })
  await e.memory.update({ ...doc, baseRevision: 0, items: [{ text: 'Quản trị: gửi bảng cho kế toán trưởng' }] })
  const before = await e.memory.get(sharedDoc())
  await e.bots.remove({ id: bot2, memory: 'move' })
  const after = await e.memory.get(sharedDoc())
  expect(after.revision).toBe(before.revision + 1)
  expect(after.items.map((i) => i.text).slice(before.items.length)).toEqual(['Quản trị: gửi bảng cho kế toán trưởng'])
  expect(after.items.map((i) => i.text)).not.toContain('Chủ: đối soát thứ Sáu')
  expect(await api.deps.systemDb.select().from(schema.memoryDocument).where(eq(schema.memoryDocument.botId, bot2))).toEqual([])
})

test('không xoá được Aris của chính mình', async () => {
  const { arisBotId } = await a.onboarding.get()
  await expect(a.bots.remove({ id: arisBotId, memory: 'delete' })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' })
})

test('GĐ 4: việc đang mở lọc theo người; chủ bot không thấy lời hứa của người khác, người đó tự đóng được việc của mình', async () => {
  const aBot = (await a.bots.create({ spaceId, name: 'Hẹn Hò', mascot: 'lam' })).id
  const mk = (userId: string, title: string) => api.deps.systemDb.transaction((tx) => upsertOpenWork(tx, api.deps.env.masterKey, { spaceId, botId: aBot, userId, title, due: new Date(Date.now() + 86_400_000) }))
  const w = await mk(cId, 'Bảng giá cho Bảo')
  const titles = async (who: typeof a) => (await who.openWork.list({ botId: aBot })).items.map((i) => i.title)
  expect(await titles(a)).not.toContain('Bảng giá cho Bảo')
  expect(await titles(c)).toContain('Bảng giá cho Bảo')
  expect((await c.openWork.list({ botId: aBot })).items.find((i) => i.id === w.id)).toMatchObject({ mine: true, dueAt: expect.any(Date) })
  await expect(a.openWork.update({ botId: aBot, id: w.id, state: 'done' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(a.openWork.delete({ botId: aBot, id: w.id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  const key = `promise:${w.id}`
  await api.deps.systemDb.transaction((tx) => notifyIn(tx, { orgId, userIds: [cId], type: 'promise.overdue', title: 't', body: '', link: '/app/today', dedupeKey: key, now: new Date() }))
  await expect(c.openWork.delete({ botId: aBot, id: w.id })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(c.openWork.save({ botId: aBot, id: w.id, title: 'đổi' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await c.openWork.update({ botId: aBot, id: w.id, state: 'done' })
  const [n] = await api.deps.systemDb.select().from(schema.notification).where(eq(schema.notification.dedupeKey, key))
  expect(n!.resolvedAt).not.toBeNull()
  // save gắn đúng người gọi.
  const s = await a.openWork.save({ botId: aBot, title: 'Việc chủ tự thêm' })
  expect((await api.deps.systemDb.select().from(schema.openWork).where(eq(schema.openWork.id, s.id)))[0]?.userId).toBe(aId)
  expect(await titles(c)).not.toContain('Việc chủ tự thêm')
})
