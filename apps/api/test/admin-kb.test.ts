import { and, eq, ne } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { schema } from '@aris/db'
import { rpcClient, runtimeCalls, seedCredential, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi, owner: ReturnType<typeof rpcClient>, member: ReturnType<typeof rpcClient>, orgId: string, ownerId: string
beforeAll(async () => {
  api = await startTestApi()
  owner = rpcClient(api, await api.signUp('chu@anphat.vn', 'Chủ'))
  await owner.members.invite({ email: 'nv@anphat.vn', role: 'member' })
  member = rpcClient(api, await api.signUp('nv@anphat.vn', 'Nhân viên'))
  const me = await owner.me.get()
  orgId = me.org.id; ownerId = me.user.id
  await seedCredential(api, { id: 'cred-oa', orgId, ownerId, models: ['gpt'] })
})
afterAll(async () => { await api?.close() })

const all = { all: true, spaceIds: [], departmentIds: [] }

test('chỉ admin tạo bộ công ty; phạm vi rỗng bị chặn; nhân viên thấy bộ toàn công ty nhưng không sửa được', async () => {
  await expect(member.admin.kb.create({ name: 'Quy chế', scope: all })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(owner.admin.kb.create({ name: 'Rỗng', scope: { all: false, spaceIds: [], departmentIds: [] } })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  const { id } = await owner.admin.kb.create({ name: 'Quy chế', scope: all })
  const spaceId = (await member.spaces.list({}))[0]!.id
  expect((await member.kb.list({ spaceId })).find((c) => c.id === id)).toMatchObject({ scope: 'org', canEdit: false, canArchive: false })
  await expect(member.kb.addNote({ collectionId: id, title: 'x', body: 'y' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(member.admin.kb.update({ id, name: 'Đổi' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await owner.kb.addNote({ collectionId: id, title: 'Điều 1', body: 'Giờ làm 8h–17h.' })
  expect((await owner.kb.sources({ collectionId: id })).length).toBe(1)
  expect((await owner.admin.kb.list({})).map((c) => c.name)).toContain('Quy chế')
})

test('tạo bộ công ty với required:true: báo runtime cập nhật persona bot của công ty', async () => {
  const botId = (await owner.bots.list({}))[0]!.id
  runtimeCalls(api).length = 0
  await owner.admin.kb.create({ name: 'Bắt buộc mới', scope: all, required: true })
  expect(runtimeCalls(api)).toContainEqual(['botUpdated', botId])
})

test('sửa, lưu trữ bộ công ty: ghi nhật ký, báo bot đang dùng; bộ của space không sửa qua admin', async () => {
  const { id } = await owner.admin.kb.create({ name: 'Bảng giá', scope: all })
  await owner.admin.kb.update({ id, name: 'Bảng giá 2026', scope: { all: false, spaceIds: [], departmentIds: [] } }).then(() => { throw new Error('phải lỗi') }, (e) => expect(e.code).toBe('BAD_REQUEST'))
  await owner.admin.kb.update({ id, name: 'Bảng giá 2026' })
  const botId = (await owner.bots.list({}))[0]!.id
  const [bot] = await api.deps.systemDb.select({ spaceId: schema.bot.spaceId }).from(schema.bot).where(eq(schema.bot.id, botId))
  await api.deps.systemDb.insert(schema.botKbCollection).values({ botId, collectionId: id, orgId, spaceId: bot!.spaceId })
  runtimeCalls(api).length = 0
  await owner.admin.kb.archive({ id })
  expect(runtimeCalls(api)).toContainEqual(['botUpdated', botId])
  expect((await owner.admin.kb.list({})).map((c) => c.id)).not.toContain(id)
  const acts = (await api.deps.systemDb.select().from(schema.auditEvent).where(eq(schema.auditEvent.targetId, id))).map((a) => a.action).sort()
  expect(acts).toEqual(['org.kb_archive', 'org.kb_create', 'org.kb_update'])
  await expect(owner.admin.kb.archive({ id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  const spaceId = (await owner.spaces.list({}))[0]!.id
  const sp = await owner.kb.create({ spaceId, name: 'Của space' })
  await expect(owner.admin.kb.update({ id: sp.id, name: 'x' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('lưu trữ bộ công ty đang bắt buộc: tắt docs-only ở bot hết bộ và báo mọi bot của công ty', async () => {
  const botId = (await owner.bots.list({}))[0]!.id
  const { id } = await owner.admin.kb.create({ name: 'Bắt buộc sẽ lưu trữ', scope: all, required: true })
  // Bot chỉ có bộ nhờ cờ bắt buộc (không có dòng gán) và đang bật docs-only.
  await api.deps.systemDb.update(schema.bot).set({ kbDocsOnly: true }).where(eq(schema.bot.id, botId))
  // Bộ bắt buộc của các test trước còn sống thì bot chưa hết bộ: tắt cờ để chỉ còn bộ này.
  await api.deps.systemDb.update(schema.kbCollection).set({ required: false }).where(and(eq(schema.kbCollection.orgId, orgId), ne(schema.kbCollection.id, id)))
  runtimeCalls(api).length = 0
  await owner.admin.kb.archive({ id })
  const [b] = await api.deps.systemDb.select({ d: schema.bot.kbDocsOnly }).from(schema.bot).where(eq(schema.bot.id, botId))
  expect(b!.d).toBe(false)
  expect(runtimeCalls(api)).toContainEqual(['botUpdated', botId])
})

test('model embedding: khai ở khoá, chọn cho Kho, kiểm qua runtime; ref lạ bị chặn', async () => {
  await owner.models.setEmbedding({ credentialId: 'cred-oa', embeddingModel: 'text-embedding-3-small' })
  expect((await owner.models.overview()).credentials.find((c) => c.id === 'cred-oa')?.embeddingModel).toBe('text-embedding-3-small')
  await expect(member.models.setEmbedding({ credentialId: 'cred-oa', embeddingModel: 'x' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  const g = await owner.admin.kbEmbedding.get({})
  expect(g.options).toEqual([{ ref: 'cred-oa/text-embedding-3-small', label: expect.stringContaining('text-embedding-3-small') }])
  await expect(owner.admin.kbEmbedding.set({ ref: 'cred-oa/khac' })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  expect((await owner.admin.kbEmbedding.set({ ref: 'cred-oa/text-embedding-3-small' })).ref).toBe('cred-oa/text-embedding-3-small')
  expect(await owner.admin.kbEmbedding.check({ ref: 'cred-oa/text-embedding-3-small' })).toMatchObject({ ok: true, dims: 1024 })
  expect(await owner.kb.status({})).toMatchObject({ embedding: true, isAdmin: true })
  // Đổi model của khoá đang dùng cho Kho thì Kho bỏ model (về chỉ từ khoá), quản trị chọn lại ở thẻ Kho (có kiểm 1.024 chiều và hỏi nạp lại).
  await owner.models.setEmbedding({ credentialId: 'cred-oa', embeddingModel: 'text-embedding-3-large' })
  expect((await owner.admin.kbEmbedding.get({})).ref).toBeNull()
  expect((await owner.admin.kbEmbedding.set({ ref: 'cred-oa/text-embedding-3-large' })).ref).toBe('cred-oa/text-embedding-3-large')
  await owner.models.setEmbedding({ credentialId: 'cred-oa', embeddingModel: null })
  expect((await owner.admin.kbEmbedding.get({})).ref).toBeNull()
  const n = await api.deps.systemDb.select().from(schema.auditEvent).where(and(eq(schema.auditEvent.orgId, orgId), eq(schema.auditEvent.action, 'org.kb_embedding')))
  expect(n.length).toBe(4)
})

test('chọn model embedding cho Kho phải gọi thử được và trả đúng 1.024 chiều; runtime lỗi thì không bật', async () => {
  await owner.models.setEmbedding({ credentialId: 'cred-oa', embeddingModel: 'emb-768' })
  const orig = api.deps.runtime.kbProbe
  try {
    api.deps.runtime.kbProbe = async () => ({ ok: false, message: 'Model trả 768 chiều, Kho cần 1.024 chiều.' })
    await expect(owner.admin.kbEmbedding.set({ ref: 'cred-oa/emb-768' })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Model trả 768 chiều, Kho cần 1.024 chiều.' })
    expect((await owner.admin.kbEmbedding.get({})).ref).toBeNull()
    api.deps.runtime.kbProbe = async () => { throw new Error('runtime sập') }
    await expect(owner.admin.kbEmbedding.set({ ref: 'cred-oa/emb-768' })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
    expect((await owner.admin.kbEmbedding.get({})).ref).toBeNull()
    // Bỏ model thì không cần gọi thử.
    api.deps.runtime.kbProbe = async () => { throw new Error('không được gọi') }
    expect((await owner.admin.kbEmbedding.set({ ref: null })).ref).toBeNull()
  } finally { api.deps.runtime.kbProbe = orig }
  expect(runtimeCalls(api).filter(([k]) => k === 'kbProbe').at(-1)?.[1]).toMatchObject({ orgId, credentialId: 'cred-oa', model: 'text-embedding-3-large' })
  await owner.models.setEmbedding({ credentialId: 'cred-oa', embeddingModel: null })
})

test('khoá đăng nhập gói (không phải api_key) không khai được embedding và không vào options', async () => {
  await seedCredential(api, { id: 'cred-plan', orgId, ownerId, models: ['gpt'] })
  await api.deps.systemDb.update(schema.modelCredential).set({ authKind: 'chatgpt', embeddingModel: 'te' }).where(eq(schema.modelCredential.id, 'cred-plan'))
  await expect(owner.models.setEmbedding({ credentialId: 'cred-plan', embeddingModel: 'te2' })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Khoá này không dùng được cho embedding' })
  expect((await owner.admin.kbEmbedding.get({})).options.map((o) => o.ref)).not.toContain('cred-plan/te')
})

test('phạm vi bộ công ty: space của công ty khác hay phòng ban bịa bị chặn; id hợp lệ được lưu bỏ trùng', async () => {
  const other = rpcClient(api, await api.signUp('khac@khac.vn', 'Khác'))
  const foreign = (await other.spaces.list({}))[0]!.id
  const mine = (await owner.spaces.list({}))[0]!.id
  const bad = 'Phòng ban hay space không thuộc công ty'
  await expect(owner.admin.kb.create({ name: 'Lạ', scope: { all: false, spaceIds: [foreign], departmentIds: [] } })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: bad })
  await expect(owner.admin.kb.create({ name: 'Bịa', scope: { all: false, spaceIds: [], departmentIds: ['khong-co'] } })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: bad })
  const { id } = await owner.admin.kb.create({ name: 'Hợp lệ', scope: { all: false, spaceIds: [mine, mine], departmentIds: [] } })
  expect((await owner.admin.kb.list({})).find((c) => c.id === id)!.orgScope).toEqual({ all: false, spaceIds: [mine], departmentIds: [] })
  await expect(owner.admin.kb.update({ id, scope: { all: false, spaceIds: [foreign], departmentIds: [] } })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: bad })
})
