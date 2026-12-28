import { afterAll, beforeAll, expect, test } from 'vitest'
import { and, eq } from 'drizzle-orm'
import { appendMessage, listChanges, readMemory, readMessage, reviewBy, schema, seal, writeMemory } from '@aris/db'
import { rpcClient, runtimeCalls, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi
let lan: ReturnType<typeof rpcClient>, thao: ReturnType<typeof rpcClient>, khac: ReturnType<typeof rpcClient>
let lanId: string, orgId: string, spaceId: string, botId: string, threadId: string
beforeAll(async () => {
  api = await startTestApi()
  lan = rpcClient(api, await api.signUp('lan@anphat.vn', 'Lan'))
  khac = rpcClient(api, await api.signUp('x@khac.vn', 'Khác'))
  const me = await lan.me.get(); lanId = me.user.id; orgId = me.org.id
  spaceId = (await lan.spaces.create({ name: 'Kế toán' })).id
  botId = (await lan.bots.create({ spaceId, name: 'Tín', mascot: 'lam' })).id
  await lan.members.invite({ email: 'thao@anphat.vn', role: 'member' })
  thao = rpcClient(api, await api.signUp('thao@anphat.vn', 'Thảo'))
  const thaoId = (await thao.me.get()).user.id
  await api.deps.systemDb.insert(schema.spaceMember).values({ spaceId, userId: thaoId, orgId, role: 'member' })
  const [th] = await api.deps.systemDb.select().from(schema.thread).where(eq(schema.thread.botId, botId))
  threadId = th!.id
})
afterAll(async () => { await api?.close() })

const master = () => api.deps.env.masterKey
const where = () => ({ spaceId, scope: 'bot' as const, botId, userId: lanId })
const read = () => api.deps.systemDb.transaction((tx) => readMemory(tx, master(), where()))
/** Thẻ memory_saved như runtime đăng: id thẻ trùng id tin. */
async function reviewed(ops: Array<{ op: 'add' | 'update' | 'delete'; id: string; text: string; before?: string }>) {
  const id = crypto.randomUUID()
  const card = { kind: 'memory_saved', id, botId, revisionBefore: 0, revisionAfter: 0, ops, ownerUserId: lanId }
  await api.deps.systemDb.transaction((tx) => appendMessage(tx, master(), { id, threadId, role: 'bot', blocks: [{ type: 'card', card }] }))
  return id
}

test('undoReview: chỉ chủ bot; xoá mục đã thêm, trả nội dung cũ; thẻ thành đã hoàn tác; lần hai không đổi gì', async () => {
  const sys = api.deps.systemDb
  await sys.transaction((tx) => writeMemory(tx, master(), { ...where(), by: `user:${lanId}`, change: () => [{ id: 'ng01', text: 'Gọi tôi là chị Lan' }] }))
  await sys.transaction((tx) => writeMemory(tx, master(), { ...where(), by: reviewBy(botId), change: (i) => [...i, { id: 'aa11', text: 'Thích báo cáo gạch đầu dòng ngắn' }, { id: 'bb22', text: 'Gửi báo cáo trước 9 giờ sáng' }] }))
  const cardId = await reviewed([
    { op: 'add', id: 'aa11', text: 'Thích báo cáo gạch đầu dòng ngắn' },
    { op: 'update', id: 'bb22', text: 'Gửi báo cáo trước 9 giờ sáng', before: 'Gửi báo cáo trước 8 giờ sáng' },
  ])
  await expect(thao.memory.undoReview({ cardId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(khac.memory.undoReview({ cardId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(lan.memory.undoReview({ cardId: 'khong-co' })).rejects.toMatchObject({ code: 'NOT_FOUND', message: 'Không còn lần nhớ này để hoàn tác.' })
  const before = await read()
  expect(await lan.memory.undoReview({ cardId })).toEqual({ ok: true, changed: 2 })
  const after = await read()
  expect(after.items.map((i) => [i.id, i.text])).toEqual([['ng01', 'Gọi tôi là chị Lan'], ['bb22', 'Gửi báo cáo trước 8 giờ sáng']])
  expect(after.revision).toBe(before.revision + 1)
  const m = await sys.transaction((tx) => readMessage(tx, master(), cardId))
  expect(m!.blocks[0]).toMatchObject({ type: 'card', card: { kind: 'memory_saved', undone: true } })
  const evs = await sys.select().from(schema.event).where(and(eq(schema.event.threadId, threadId), eq(schema.event.type, 'thread.message.updated')))
  expect(evs.length).toBeGreaterThan(0)
  expect(runtimeCalls(api)).toContainEqual(['memoryChanged', { spaceId, botId }])
  expect(await lan.memory.undoReview({ cardId })).toEqual({ ok: true, changed: 0 })
  expect((await read()).revision).toBe(after.revision)
})

test('người ghi "Tự nhớ" trong memory.get và lịch sử; mục người dùng đã sửa sau lượt rà thì hoàn tác để yên', async () => {
  const sys = api.deps.systemDb
  await sys.transaction((tx) => writeMemory(tx, master(), { ...where(), by: reviewBy(botId), change: (i) => [...i, { id: 'cc33', text: 'Thích bảng màu xanh' }] }))
  const cardId = await reviewed([{ op: 'add', id: 'cc33', text: 'Thích bảng màu xanh' }])
  const view = await lan.memory.get({ scope: 'bot', botId })
  expect(view.items.find((i) => i.id === 'cc33')!.by).toEqual({ kind: 'review', id: botId, name: 'Tự nhớ', mascot: null, me: false })
  expect((await lan.memory.revisions({ scope: 'bot', botId }))[0]!.by).toMatchObject({ kind: 'review', name: 'Tự nhớ' })
  await lan.memory.update({ scope: 'bot', botId, baseRevision: view.revision, items: view.items.map((i) => ({ id: i.id, text: i.id === 'cc33' ? 'Thích bảng màu xanh lá' : i.text })) })
  expect(await lan.memory.undoReview({ cardId })).toEqual({ ok: true, changed: 0 })
  expect((await lan.memory.get({ scope: 'bot', botId })).items.find((i) => i.id === 'cc33')).toMatchObject({ text: 'Thích bảng màu xanh lá', by: { kind: 'user', id: lanId } })
})

test('công tắc bot: chỉ chủ bot đổi; công ty tắt thì khoá', async () => {
  expect(await lan.memory.reviewSetting({ botId })).toEqual({ on: true, orgOn: true, canChange: true })
  expect(await thao.memory.reviewSetting({ botId })).toEqual({ on: true, orgOn: true, canChange: false })
  await expect(thao.memory.setReview({ botId, on: false })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(khac.memory.reviewSetting({ botId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect(await lan.memory.setReview({ botId, on: false })).toEqual({ on: false, orgOn: true, canChange: true })
  expect((await api.deps.systemDb.select().from(schema.bot).where(eq(schema.bot.id, botId)))[0]!.memoryReview).toBe(false)
  await lan.memory.setReview({ botId, on: true })
  await lan.admin.memoryReview.set({ on: false })
  expect(await lan.memory.reviewSetting({ botId })).toEqual({ on: true, orgOn: false, canChange: true })
  await expect(lan.memory.setReview({ botId, on: false })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED', message: 'Quản trị đã tắt' })
  await lan.admin.memoryReview.set({ on: true })
})

test('quản trị space và quản trị công ty không phải chủ bot thì không đổi được công tắc bot', async () => {
  await lan.members.invite({ email: 'qtspace@anphat.vn', role: 'member' })
  const qtSpace = rpcClient(api, await api.signUp('qtspace@anphat.vn', 'QT space'))
  await api.deps.systemDb.insert(schema.spaceMember).values({ spaceId, userId: (await qtSpace.me.get()).user.id, orgId, role: 'admin' })
  await lan.members.invite({ email: 'qtcty@anphat.vn', role: 'admin' })
  const qtCty = rpcClient(api, await api.signUp('qtcty@anphat.vn', 'QT công ty'))
  // Quản trị công ty không ở trong space thì không thấy bot (NOT_FOUND); cho vào space như thành viên để thử đúng quyền đổi công tắc.
  await api.deps.systemDb.insert(schema.spaceMember).values({ spaceId, userId: (await qtCty.me.get()).user.id, orgId, role: 'member' })
  await expect(qtSpace.memory.setReview({ botId, on: false })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(qtCty.memory.setReview({ botId, on: false })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect((await api.deps.systemDb.select().from(schema.bot).where(eq(schema.bot.id, botId)))[0]!.memoryReview).toBe(true)
})

test('admin.memoryReview: chỉ quản trị; model phụ chỉ từ khoá công ty còn dùng được; nhật ký có trước/sau', async () => {
  const sys = api.deps.systemDb
  await sys.insert(schema.modelCredential).values([
    { id: 'mr-cr1', orgId, ownerId: lanId, label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', apiKey: seal(master(), 'k', 'model_credential:mr-cr1'), models: ['deepseek-flash'] },
    { id: 'mr-cr2', orgId, ownerId: lanId, spaceId, label: 'Riêng', baseUrl: 'https://x.test/v1', apiKey: seal(master(), 'k', 'model_credential:mr-cr2'), models: ['rieng'] },
  ])
  await expect(thao.admin.memoryReview.get({})).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(thao.admin.memoryReview.set({ on: false })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  const g = await lan.admin.memoryReview.get({})
  expect(g).toMatchObject({ on: true, helperModel: null, helperUsable: true })
  expect(g.models).toContainEqual({ ref: 'mr-cr1/deepseek-flash', label: 'deepseek-flash' })
  expect(g.models.some((m) => m.ref.startsWith('mr-cr2/'))).toBe(false)
  await expect(lan.admin.memoryReview.set({ helperModel: 'mr-cr2/rieng' })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Model này không dùng được' })
  expect(await lan.admin.memoryReview.set({ helperModel: 'mr-cr1/deepseek-flash' })).toMatchObject({ helperModel: 'mr-cr1/deepseek-flash', helperUsable: true })
  await sys.update(schema.modelCredential).set({ lastCheckOk: false }).where(eq(schema.modelCredential.id, 'mr-cr1'))
  expect(await lan.admin.memoryReview.get({})).toMatchObject({ helperModel: 'mr-cr1/deepseek-flash', helperUsable: false })
  expect(await lan.admin.memoryReview.set({ helperModel: null })).toMatchObject({ helperModel: null, helperUsable: true })
  const audit = await sys.select().from(schema.auditEvent).where(eq(schema.auditEvent.orgId, orgId)).orderBy(schema.auditEvent.createdAt)
  expect(audit.filter((a) => a.action.startsWith('org.')).map((a) => [a.action, a.detail])).toEqual([
    ['org.memory_review', { before: true, after: false }],
    ['org.memory_review', { before: false, after: true }],
    ['org.helper_model', { before: null, after: 'mr-cr1/deepseek-flash' }],
    ['org.helper_model', { before: 'mr-cr1/deepseek-flash', after: null }],
  ])
})

test('đổi Model phụ thì runtime đẩy Model phụ mới cho các phiên đang mở, không tắt runner; chỉ đổi công tắc thì không', async () => {
  await api.deps.systemDb.update(schema.modelCredential).set({ lastCheckOk: null }).where(eq(schema.modelCredential.id, 'mr-cr1'))
  const helperCalls = () => runtimeCalls(api).filter(([n]) => n === 'helperChanged').length
  const modelsCalls = () => runtimeCalls(api).filter(([n]) => n === 'modelsChanged').length
  const before = helperCalls(), modelsBefore = modelsCalls()
  await lan.admin.memoryReview.set({ on: false })
  await lan.admin.memoryReview.set({ on: true })
  expect(helperCalls()).toBe(before)
  await lan.admin.memoryReview.set({ helperModel: 'mr-cr1/deepseek-flash' })
  expect(helperCalls()).toBe(before + 1)
  expect(runtimeCalls(api).filter(([n]) => n === 'helperChanged').at(-1)).toEqual(['helperChanged', orgId])
  await lan.admin.memoryReview.set({ helperModel: 'mr-cr1/deepseek-flash' })
  expect(helperCalls()).toBe(before + 1)
  await lan.admin.memoryReview.set({ helperModel: null })
  expect(helperCalls()).toBe(before + 2)
  // Không tắt runner: modelsChanged (retire runner) không được gọi.
  expect(modelsCalls()).toBe(modelsBefore)
})

test('bảo mật: tin người dùng, thẻ của người khác, bot đổi chủ đều NOT_FOUND và không ghi gì; model phụ của công ty khác bị chặn', async () => {
  const sys = api.deps.systemDb
  const gone = { code: 'NOT_FOUND', message: 'Không còn lần nhớ này để hoàn tác.' }
  // Tin role user chứa thẻ memory_saved: không hoàn tác được.
  const uid = crypto.randomUUID()
  const card = { kind: 'memory_saved', id: uid, botId, revisionBefore: 0, revisionAfter: 0, ops: [{ op: 'add', id: 'zz99', text: 'x' }], ownerUserId: lanId }
  await sys.transaction((tx) => appendMessage(tx, master(), { id: uid, threadId, role: 'user', authorId: lanId, blocks: [{ type: 'card', card }] }))
  await expect(lan.memory.undoReview({ cardId: uid })).rejects.toMatchObject(gone)
  // Thẻ ghi ownerUserId là người khác.
  const oid = crypto.randomUUID()
  await sys.transaction((tx) => appendMessage(tx, master(), { id: oid, threadId, role: 'bot', blocks: [{ type: 'card', card: { ...card, id: oid, ownerUserId: 'nguoi-khac' } }] }))
  await expect(lan.memory.undoReview({ cardId: oid })).rejects.toMatchObject(gone)
  // Bot đã đổi chủ: người từng là chủ không hoàn tác được nữa.
  const cardId = await reviewed([{ op: 'add', id: 'dd44', text: 'Mục thử đổi chủ' }])
  const thaoId = (await thao.me.get()).user.id
  await sys.update(schema.bot).set({ ownerId: thaoId }).where(eq(schema.bot.id, botId))
  await expect(lan.memory.undoReview({ cardId })).rejects.toMatchObject(gone)
  await sys.update(schema.bot).set({ ownerId: lanId }).where(eq(schema.bot.id, botId))
  // Model phụ thuộc khoá của công ty khác.
  const [other] = await sys.select().from(schema.member).where(eq(schema.member.userId, (await khac.me.get()).user.id))
  await sys.insert(schema.modelCredential).values({ id: 'mr-x1', orgId: other!.organizationId, ownerId: other!.userId, label: 'Khác', baseUrl: 'https://y.test/v1', apiKey: seal(master(), 'k', 'model_credential:mr-x1'), models: ['m'] })
  await expect(lan.admin.memoryReview.set({ helperModel: 'mr-x1/m' })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Model này không dùng được' })
})

test('NC7: thẻ có batchId thì hoàn tác bằng undoBatch: lô của lượt tự nhớ đánh dấu đã hoàn tác, sinh lô undo', async () => {
  const sys = api.deps.systemDb
  const w = await sys.transaction((tx) => writeMemory(tx, master(), { ...where(), by: reviewBy(botId), change: (i) => [...i, { id: 'nc71', text: 'Thích họp buổi sáng' }] }))
  const id = crypto.randomUUID()
  const card = { kind: 'memory_saved', id, botId, revisionBefore: 0, revisionAfter: w.revision, ops: [{ op: 'add', id: 'nc71', text: 'Thích họp buổi sáng' }], ownerUserId: lanId, batchId: w.batchId }
  await sys.transaction((tx) => appendMessage(tx, master(), { id, threadId, role: 'bot', blocks: [{ type: 'card', card }] }))
  expect(await lan.memory.undoReview({ cardId: id })).toEqual({ ok: true, changed: 1 })
  expect((await read()).items.some((i) => i.id === 'nc71')).toBe(false)
  const batches = await sys.transaction((tx) => listChanges(tx, master(), where()))
  expect(batches[0]!.source).toBe('undo')
  expect(batches.find((b) => b.batchId === w.batchId)!.undone).toBe(true)
  expect(await lan.memory.undoReview({ cardId: id })).toEqual({ ok: true, changed: 0 })
})

test('NC7: thẻ giữ batchId và exp qua lưu/đọc tin; lô đã hoàn tác từ Nhật ký thì undoReview không đổi gì', async () => {
  const sys = api.deps.systemDb
  const w = await sys.transaction((tx) => writeMemory(tx, master(), { ...where(), by: reviewBy(botId), change: (i) => [...i, { id: 'nc72', text: 'Khuyến mãi tháng này', exp: '2099-01-01' }] }))
  const id = crypto.randomUUID()
  const card = { kind: 'memory_saved', id, botId, revisionBefore: 0, revisionAfter: w.revision, ops: [{ op: 'add', id: 'nc72', text: 'Khuyến mãi tháng này', exp: '2099-01-01' }], ownerUserId: lanId, batchId: w.batchId }
  await sys.transaction((tx) => appendMessage(tx, master(), { id, threadId, role: 'bot', blocks: [{ type: 'card', card }] }))
  const m = await sys.transaction((tx) => readMessage(tx, master(), id))
  expect(m!.blocks[0]).toMatchObject({ card: { batchId: w.batchId, ops: [{ exp: '2099-01-01' }] } })
  await lan.memory.undoBatch({ scope: 'bot', botId, batchId: w.batchId })
  expect(await lan.memory.undoReview({ cardId: id })).toEqual({ ok: true, changed: 0 })
})

test('chatSuggest: mặc định bật, tắt ghi cột và nhật ký, bật lại; thành viên thường không đổi được', async () => {
  const sys = api.deps.systemDb
  expect((await lan.admin.memoryReview.get({})).chatSuggest).toBe(true)
  const off = await lan.admin.memoryReview.set({ chatSuggest: false })
  expect(off).toMatchObject({ chatSuggest: false, on: true })
  expect((await lan.admin.memoryReview.get({})).chatSuggest).toBe(false)
  expect((await sys.select().from(schema.orgPolicy).where(eq(schema.orgPolicy.orgId, orgId)))[0]!.chatSuggest).toBe(false)
  const audits = (await sys.select().from(schema.auditEvent).where(eq(schema.auditEvent.action, 'policy.chat_suggest')))
  expect(audits.map((a) => a.detail)).toEqual([{ before: true, after: false }])
  // Đặt lại cùng giá trị: không thêm nhật ký.
  await lan.admin.memoryReview.set({ chatSuggest: false })
  expect(await sys.select().from(schema.auditEvent).where(eq(schema.auditEvent.action, 'policy.chat_suggest'))).toHaveLength(1)
  await expect(thao.admin.memoryReview.set({ chatSuggest: true })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect((await lan.admin.memoryReview.set({ chatSuggest: true })).chatSuggest).toBe(true)
})
