import { afterAll, beforeAll, expect, test } from 'vitest'
import { eq } from 'drizzle-orm'
import { dropRest, putRest, schema } from '@aris/db'
import { startMockGateway, type MockGateway } from '@aris/testkit'
import { PERSONAL_OFF } from '../src/model-check.ts'
import { rpcClient, runtimeCalls, startTestApi, type TestApi } from './helpers.ts'

type Client = ReturnType<typeof rpcClient>
const MODELS = ['m1', 'm2', 'm3', 'm4', 'm5', 'm6']
const NOT_USABLE = 'Model này không dùng được cho bot này.'

let api: TestApi, mock: MockGateway
let owner: Client, admin: Client, ha: Client, bao: Client
let cty: { id: string }, kho: string
let n = 0
const e = (c: { id: string }, modelId: string) => ({ credentialId: c.id, modelId })
const ids = async (c: Client, botId: string) => (await c.bots.models({ id: botId })).chain.map((x) => `${x.credentialId}/${x.modelId}`)
const newBot = (c: Client, spaceId: string) => c.bots.create({ spaceId, name: `Bot ${++n}`, mascot: 'lam' })
const personal = async (c: Client) => (await c.spaces.list()).find((s) => s.isPersonal)!
/** Bot trong space cá nhân của người dùng, chuỗi đặt sẵn bằng đúng API đang thử. */
const arisOf = async (c: Client) => (await c.bots.list({ spaceId: (await personal(c)).id }))[0]!
const connectOwn = (c: Client, label: string) => c.models.connect({ label, baseUrl: mock.url, apiKey: 'sk-rieng-9999', models: ['p1'], scope: 'personal' })

beforeAll(async () => {
  mock = await startMockGateway(); api = await startTestApi()
  owner = rpcClient(api, await api.signUp('sep@anphat.vn', 'Sếp'))
  for (const [email, role] of [['admin@anphat.vn', 'admin'], ['ha@anphat.vn', 'member'], ['bao@anphat.vn', 'member']] as const) await owner.members.invite({ email, role })
  admin = rpcClient(api, await api.signUp('admin@anphat.vn', 'Quản trị'))
  ha = rpcClient(api, await api.signUp('ha@anphat.vn', 'Lê Thu Hà'))
  bao = rpcClient(api, await api.signUp('bao@anphat.vn', 'Phạm Quốc Bảo'))
  cty = await owner.models.connect({ label: 'Công ty', baseUrl: mock.url, apiKey: 'sk-cong-ty-1111', models: MODELS, scope: 'org' })
  const space = await owner.spaces.create({ name: 'Kho' })
  kho = space.id
  const orgId = (await owner.me.get()).org.id
  for (const [c, role] of [[ha, 'member'], [admin, 'admin']] as const) await api.deps.systemDb.insert(schema.spaceMember).values({ spaceId: kho, userId: (await c.me.get()).user.id, orgId, role })
})
afterAll(async () => { await api?.close(); await mock?.close() })

test('setModels: ghi đúng thứ tự, models đọc lại đúng', async () => {
  const bot = await newBot(owner, kho)
  expect(await owner.bots.setModels({ id: bot.id, chain: [e(cty, 'm3'), e(cty, 'm1'), e(cty, 'm2')] })).toEqual({ ok: true })
  expect(await owner.bots.models({ id: bot.id })).toEqual({
    canEdit: true,
    chain: ['m3', 'm1', 'm2'].map((m) => ({ credentialId: cty.id, modelId: m, usable: true, label: 'Công ty', scope: 'org', restUntil: null, restKind: null, inUse: false, offLabel: null, planOwnerName: null, chatOnly: false })),
  })
  expect((await owner.bots.list({ spaceId: kho })).find((b) => b.id === bot.id)).toMatchObject({ modelProvider: cty.id, modelId: 'm3' })
  await owner.bots.setModels({ id: bot.id, chain: [e(cty, 'm2'), e(cty, 'm3')] })
  expect(await ids(owner, bot.id)).toEqual([`${cty.id}/m2`, `${cty.id}/m3`])
})

test('setModels: quá 5 model hoặc trùng model thì BAD_REQUEST', async () => {
  const bot = await newBot(owner, kho)
  await owner.bots.setModels({ id: bot.id, chain: [e(cty, 'm1')] })
  await expect(owner.bots.setModels({ id: bot.id, chain: MODELS.map((m) => e(cty, m)) })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await expect(owner.bots.setModels({ id: bot.id, chain: [e(cty, 'm1'), e(cty, 'm2'), e(cty, 'm1')] })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  // Năm model vẫn được.
  await owner.bots.setModels({ id: bot.id, chain: MODELS.slice(0, 5).map((m) => e(cty, m)) })
  expect(await ids(owner, bot.id)).toHaveLength(5)
  // Bị từ chối thì chuỗi cũ còn nguyên.
  await expect(owner.bots.setModels({ id: bot.id, chain: [e(cty, 'm6'), e(cty, 'm6')] })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  expect(await ids(owner, bot.id)).toEqual(MODELS.slice(0, 5).map((m) => `${cty.id}/${m}`))
})

test('setModels: chuỗi rỗng thì BAD_REQUEST', async () => {
  const bot = await newBot(owner, kho)
  await owner.bots.setModels({ id: bot.id, chain: [e(cty, 'm1'), e(cty, 'm2')] })
  await expect(owner.bots.setModels({ id: bot.id, chain: [] })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  expect(await ids(owner, bot.id)).toEqual([`${cty.id}/m1`, `${cty.id}/m2`])
})

test('setModels: model của người khác hoặc ngoài tổ chức thì BAD_REQUEST, không lộ tên', async () => {
  const bot = await newBot(owner, kho)
  const mine = await connectOwn(ha, 'Riêng của Hà kín')
  const stranger = rpcClient(api, await api.signUp('la@khac.vn', 'Người Lạ'))
  const outside = await stranger.models.connect({ label: 'Của tổ chức khác', baseUrl: mock.url, apiKey: 'sk-ngoai-0000', models: ['x1'], scope: 'org' })
  const bad = [e(mine, 'p1'), e(outside, 'x1'), e({ id: 'khong-co-that' }, 'm1'), e(cty, 'khong-co-model')]
  for (const entry of bad) {
    const err = await owner.bots.setModels({ id: bot.id, chain: [e(cty, 'm1'), entry] }).catch((x) => x)
    expect(err).toMatchObject({ code: 'BAD_REQUEST', message: NOT_USABLE })
    expect(JSON.stringify(err)).not.toMatch(/Hà|tổ chức khác/)
  }
  // Admin cũng không thêm được nhà cung cấp riêng của người khác vào bot khác.
  await expect(admin.bots.setModels({ id: bot.id, chain: [e(cty, 'm1'), e(mine, 'p1')] })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: NOT_USABLE })
  expect(await ids(owner, bot.id)).toEqual([])
})

test('setModels: dòng đã có sẵn mà nay không dùng được thì được giữ, thêm mới thì bị từ chối', async () => {
  const aris = await arisOf(ha)
  const own1 = await connectOwn(ha, 'Hà một'), own2 = await connectOwn(ha, 'Hà hai')
  await ha.bots.setModels({ id: aris.id, chain: [e(cty, 'm1'), e(own1, 'p1')] })
  await owner.models.setPersonalPolicy({ allow: false })
  try {
    expect((await ha.bots.models({ id: aris.id })).chain.map((x) => x.usable)).toEqual([true, false])
    // Giữ dòng cũ không dùng được, thêm một dòng dùng được vẫn qua.
    await ha.bots.setModels({ id: aris.id, chain: [e(cty, 'm1'), e(own1, 'p1'), e(cty, 'm2')] })
    expect(await ids(ha, aris.id)).toEqual([`${cty.id}/m1`, `${own1.id}/p1`, `${cty.id}/m2`])
    // Thêm mới một dòng không dùng được thì bị từ chối, chuỗi cũ còn nguyên.
    await expect(ha.bots.setModels({ id: aris.id, chain: [e(cty, 'm1'), e(own1, 'p1'), e(own2, 'p1')] })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: NOT_USABLE })
    expect(await ids(ha, aris.id)).toEqual([`${cty.id}/m1`, `${own1.id}/p1`, `${cty.id}/m2`])
  } finally { await owner.models.setPersonalPolicy({ allow: true }) }
})

test('setModels: thành viên không phải chủ bot thì FORBIDDEN', async () => {
  const bot = await newBot(owner, kho)
  await owner.bots.setModels({ id: bot.id, chain: [e(cty, 'm1')] })
  expect((await ha.bots.models({ id: bot.id })).canEdit).toBe(false)
  await expect(ha.bots.setModels({ id: bot.id, chain: [e(cty, 'm2')] })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect(await ids(owner, bot.id)).toEqual([`${cty.id}/m1`])
  // Quản trị công ty sửa được bot của người khác.
  expect((await admin.bots.models({ id: bot.id })).canEdit).toBe(true)
})

test('setModels: gọi runtime.botUpdated', async () => {
  const bot = await newBot(owner, kho)
  const count = () => runtimeCalls(api).filter(([k, v]) => k === 'botUpdated' && v === bot.id).length
  const before = count()
  await owner.bots.setModels({ id: bot.id, chain: [e(cty, 'm1'), e(cty, 'm2')] })
  expect(count()).toBe(before + 1)
  await expect(owner.bots.setModels({ id: bot.id, chain: [] })).rejects.toBeTruthy()
  expect(count()).toBe(before + 1)
})

test('bots.update đổi model đã có trong chuỗi: đổi chỗ, model cũ ở lại', async () => {
  const bot = await newBot(owner, kho)
  await owner.bots.setModels({ id: bot.id, chain: [e(cty, 'm1'), e(cty, 'm2'), e(cty, 'm3')] })
  const updated = await owner.bots.update({ id: bot.id, patch: { modelProvider: cty.id, modelId: 'm3' } })
  expect(updated).toMatchObject({ modelProvider: cty.id, modelId: 'm3' })
  expect(await ids(owner, bot.id)).toEqual([`${cty.id}/m3`, `${cty.id}/m1`, `${cty.id}/m2`])
})

test('bots.update đổi sang model chưa có: thay model đầu, dự phòng giữ nguyên', async () => {
  const bot = await newBot(owner, kho)
  await owner.bots.setModels({ id: bot.id, chain: [e(cty, 'm1'), e(cty, 'm2'), e(cty, 'm3')] })
  await owner.bots.update({ id: bot.id, patch: { modelProvider: cty.id, modelId: 'm5' } })
  expect(await ids(owner, bot.id)).toEqual([`${cty.id}/m5`, `${cty.id}/m2`, `${cty.id}/m3`])
})

test('send: model đầu bị công ty tắt nhưng chuỗi còn model khác thì vẫn gửi được', async () => {
  const aris = await arisOf(bao)
  const own = await connectOwn(bao, 'Của Bảo')
  await bao.bots.setModels({ id: aris.id, chain: [e(own, 'p1'), e(cty, 'm1')] })
  await owner.models.setPersonalPolicy({ allow: false })
  try {
    const sent = await bao.threads.send({ botId: aris.id, text: 'chào', clientNonce: 'chuoi-con' })
    expect(sent.runId).toBeTruthy()
    expect(runtimeCalls(api).some(([k, v]) => k === 'prompt' && v.runId === sent.runId)).toBe(true)
  } finally { await owner.models.setPersonalPolicy({ allow: true }) }
})

test('send: cả chuỗi bị tắt thì PRECONDITION_FAILED với câu PERSONAL_OFF', async () => {
  const aris = await arisOf(bao)
  const own1 = await connectOwn(bao, 'Bảo một'), own2 = await connectOwn(bao, 'Bảo hai')
  await bao.bots.setModels({ id: aris.id, chain: [e(own1, 'p1'), e(own2, 'p1')] })
  await owner.models.setPersonalPolicy({ allow: false })
  try {
    await expect(bao.threads.send({ botId: aris.id, text: 'chào', clientNonce: 'chuoi-tat' })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED', message: PERSONAL_OFF })
  } finally { await owner.models.setPersonalPolicy({ allow: true }) }
  // Bot chưa từng có model thì vẫn báo câu cũ.
  const empty = await newBot(owner, kho)
  await expect(owner.threads.send({ botId: empty.id, text: 'chào', clientNonce: 'chuoi-rong' })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED', message: 'Bot chưa có model. Hãy kết nối model trước.' })
})

test('send: mọi nhà cung cấp trong chuỗi đã bị xoá thì không nói công ty đã tắt', async () => {
  const aris = await arisOf(bao)
  const own1 = await connectOwn(bao, 'Bảo xoá một'), own2 = await connectOwn(bao, 'Bảo xoá hai')
  await bao.bots.setModels({ id: aris.id, chain: [e(own1, 'p1'), e(own2, 'p1')] })
  await admin.models.remove({ credentialId: own1.id })
  await admin.models.remove({ credentialId: own2.id })
  await expect(bao.threads.send({ botId: aris.id, text: 'chào', clientNonce: 'chuoi-da-xoa' })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED', message: 'Bot không còn model nào dùng được. Hãy chọn model khác.' })
  await bao.bots.setModels({ id: aris.id, chain: [e(cty, 'm1')] })
})

test('admin xoá provider riêng của người khác: model sau lên đầu, dòng cũ Không khả dụng, báo tên model đang chạy', async () => {
  const aris = await arisOf(ha)
  const own = await connectOwn(ha, 'Hà bị xoá')
  await ha.bots.setModels({ id: aris.id, chain: [e(own, 'p1'), e(cty, 'm2')] })
  expect(await admin.models.remove({ credentialId: own.id })).toEqual({ ok: true })
  expect((await ha.bots.list({ spaceId: aris.spaceId })).find((b) => b.id === aris.id)).toMatchObject({ modelProvider: cty.id, modelId: 'm2' })
  expect(await ids(ha, aris.id)).toEqual([`${cty.id}/m2`, 'null/p1'])
  const notice = JSON.stringify((await ha.threads.history({ botId: aris.id })).messages.at(-1))
  expect(notice).toContain('Admin đã xoá nhà cung cấp Hà bị xoá')
  expect(notice).toContain('chạy tiếp bằng m2')
  expect(notice).not.toContain('chưa có model')
  const sent = await ha.threads.send({ botId: aris.id, text: 'chào', clientNonce: 'chuoi-admin-xoa' })
  expect(sent.runId).toBeTruthy()
})

test('admin xoá provider riêng, không còn model nào dùng được: model đầu null và báo hết model', async () => {
  const aris = await arisOf(ha)
  const own = await connectOwn(ha, 'Hà hết model')
  await ha.bots.setModels({ id: aris.id, chain: [e(own, 'p1')] })
  await admin.models.remove({ credentialId: own.id })
  expect((await ha.bots.list({ spaceId: aris.spaceId })).find((b) => b.id === aris.id)).toMatchObject({ modelProvider: null, modelId: null })
  const notice = JSON.stringify((await ha.threads.history({ botId: aris.id })).messages.at(-1))
  expect(notice).toContain('không còn model nào dùng được')
  // Dòng đã xoá ở lại để hiện Không khả dụng, nên gửi tin báo hết model chứ không phải chưa từng có model.
  expect((await ha.bots.models({ id: aris.id })).chain).toEqual([{ credentialId: null, modelId: 'p1', usable: false, label: null, scope: null, restUntil: null, restKind: null, inUse: false, offLabel: null, planOwnerName: null, chatOnly: false }])
  await expect(ha.threads.send({ botId: aris.id, text: 'chào', clientNonce: 'chuoi-het-model' })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED', message: 'Bot không còn model nào dùng được. Hãy chọn model khác.' })
  await ha.bots.setModels({ id: aris.id, chain: [e(cty, 'm1')] })
})

test('model đầu chuyển sang dòng đang bị tắt: báo hết model, danh sách bot đánh dấu chưa dùng được, bật lại thì dùng được', async () => {
  const tam = await owner.models.connect({ label: 'Công ty tạm 2', baseUrl: mock.url, apiKey: 'sk-tam-2222', models: ['t2'], scope: 'org' })
  const aris = await arisOf(ha)
  const own = await connectOwn(ha, 'Hà đang tắt')
  await ha.bots.setModels({ id: aris.id, chain: [e(tam, 't2'), e(own, 'p1')] })
  const row = async () => (await ha.bots.list({ spaceId: aris.spaceId })).find((b) => b.id === aris.id)
  expect(await row()).toMatchObject({ modelUsable: true })
  await owner.models.setPersonalPolicy({ allow: false })
  try {
    await admin.models.remove({ credentialId: tam.id, detach: true })
    expect(await row()).toMatchObject({ modelProvider: own.id, modelId: 'p1', modelUsable: false })
    const notice = JSON.stringify((await ha.threads.history({ botId: aris.id })).messages.at(-1))
    expect(notice).toContain('không còn model nào dùng được')
    expect(notice).not.toContain('chưa có model')
  } finally { await owner.models.setPersonalPolicy({ allow: true }) }
  expect(await row()).toMatchObject({ modelProvider: own.id, modelId: 'p1', modelUsable: true })
  await ha.bots.setModels({ id: aris.id, chain: [e(cty, 'm1')] })
  await ha.models.remove({ credentialId: own.id })
})

test('admin xoá provider công ty: đếm bot có model ở mọi vị trí, nêu số bot mất hết model; xác nhận rồi từng bot đi đúng đường', async () => {
  const tam = await owner.models.connect({ label: 'Công ty tạm', baseUrl: mock.url, apiKey: 'sk-tam-1111', models: ['t1'], scope: 'org' })
  const dau = await newBot(ha, kho), mot = await newBot(ha, kho), sau = await newBot(ha, kho)
  await ha.bots.setModels({ id: dau.id, chain: [e(tam, 't1'), e(cty, 'm2')] })
  await ha.bots.setModels({ id: mot.id, chain: [e(tam, 't1')] })
  await ha.bots.setModels({ id: sau.id, chain: [e(cty, 'm3'), e(tam, 't1')] })
  expect((await admin.models.overview()).credentials.find((c) => c.id === tam.id)).toMatchObject({ botCount: 3, botsLosingAll: 1 })
  await expect(admin.models.remove({ credentialId: tam.id })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED', message: expect.stringContaining('3 bot') })
  // Bị từ chối thì chuỗi còn nguyên.
  expect(await ids(ha, dau.id)).toEqual([`${tam.id}/t1`, `${cty.id}/m2`])
  expect(await admin.models.remove({ credentialId: tam.id, detach: true })).toEqual({ ok: true })
  const list = await ha.bots.list({ spaceId: kho })
  expect(list.find((b) => b.id === dau.id)).toMatchObject({ modelProvider: cty.id, modelId: 'm2' })
  expect(list.find((b) => b.id === mot.id)).toMatchObject({ modelProvider: null, modelId: null })
  expect(list.find((b) => b.id === sau.id)).toMatchObject({ modelProvider: cty.id, modelId: 'm3' })
  expect(await ids(ha, dau.id)).toEqual([`${cty.id}/m2`, 'null/t1'])
  expect(await ids(ha, sau.id)).toEqual([`${cty.id}/m3`, 'null/t1'])
  const lastOf = async (id: string) => JSON.stringify((await ha.threads.history({ botId: id })).messages.at(-1))
  expect(await lastOf(dau.id)).toContain('chạy tiếp bằng m2')
  expect(await lastOf(mot.id)).toContain('không còn model nào dùng được')
  expect(await lastOf(sau.id)).toContain('chạy tiếp bằng m3')
})

test('setModels: chủ bot được trộn model công ty và riêng của mình theo cả hai chiều; riêng của người khác thì từ chối', async () => {
  const aris = await arisOf(bao)
  const own = await connectOwn(bao, 'Bảo trộn'), other = await connectOwn(ha, 'Hà trộn')
  await bao.bots.setModels({ id: aris.id, chain: [e(cty, 'm1'), e(own, 'p1')] })
  expect(await ids(bao, aris.id)).toEqual([`${cty.id}/m1`, `${own.id}/p1`])
  await bao.bots.setModels({ id: aris.id, chain: [e(own, 'p1'), e(cty, 'm1')] })
  expect(await ids(bao, aris.id)).toEqual([`${own.id}/p1`, `${cty.id}/m1`])
  await expect(bao.bots.setModels({ id: aris.id, chain: [e(cty, 'm1'), e(other, 'p1')] })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await expect(bao.bots.setModels({ id: aris.id, chain: [e(other, 'p1'), e(cty, 'm1')] })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
})

test('setModels: dòng nhà cung cấp đã xoá giữ được khi đổi thứ tự, không được đứng đầu, Bỏ thì mất', async () => {
  const aris = await arisOf(bao)
  const own = await connectOwn(bao, 'Bảo mất')
  await bao.bots.setModels({ id: aris.id, chain: [e(cty, 'm1'), e(own, 'p1'), e(cty, 'm2')] })
  await bao.models.remove({ credentialId: own.id })
  const gone = { credentialId: null, modelId: 'p1' }
  await bao.bots.setModels({ id: aris.id, chain: [e(cty, 'm2'), gone, e(cty, 'm1')] })
  expect(await ids(bao, aris.id)).toEqual([`${cty.id}/m2`, 'null/p1', `${cty.id}/m1`])
  await expect(bao.bots.setModels({ id: aris.id, chain: [gone, e(cty, 'm1')] })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  // Dòng null chưa có trong chuỗi thì không tự thêm được.
  await expect(bao.bots.setModels({ id: aris.id, chain: [e(cty, 'm2'), { credentialId: null, modelId: 'khong-co' }] })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await bao.bots.setModels({ id: aris.id, chain: [e(cty, 'm2'), e(cty, 'm1')] })
  expect(await ids(bao, aris.id)).toEqual([`${cty.id}/m2`, `${cty.id}/m1`])
})

test('chủ xoá provider chỉ nằm ở vị trí dự phòng: xoá được, dòng thành Không khả dụng', async () => {
  const aris = await arisOf(bao)
  const own = await connectOwn(bao, 'Bảo dự phòng')
  await bao.bots.setModels({ id: aris.id, chain: [e(cty, 'm1'), e(own, 'p1')] })
  expect(await bao.models.remove({ credentialId: own.id })).toEqual({ ok: true })
  expect((await bao.bots.models({ id: aris.id })).chain).toEqual([
    { credentialId: cty.id, modelId: 'm1', usable: true, label: 'Công ty', scope: 'org', restUntil: null, restKind: null, inUse: false, offLabel: null, planOwnerName: null, chatOnly: false },
    { credentialId: null, modelId: 'p1', usable: false, label: null, scope: null, restUntil: null, restKind: null, inUse: false, offLabel: null, planOwnerName: null, chatOnly: false },
  ])
})

const turn = (bot: { id: string; spaceId: string }, orgId: string, model: string, at: string, kind = 'turn') =>
  ({ orgId, spaceId: bot.spaceId, botId: bot.id, model, kind, inputTokens: 1, outputTokens: 1, createdAt: new Date(at) })
const inUse = async (c: Client, botId: string) => (await c.bots.models({ id: botId })).chain.filter((x) => x.inUse).map((x) => x.modelId)

test('bots.models: inUse là model của dòng usage kind turn mới nhất, chỉ tính khi model đó còn trong chuỗi', async () => {
  const bot = await newBot(owner, kho)
  const orgId = (await owner.me.get()).org.id
  await owner.bots.setModels({ id: bot.id, chain: [e(cty, 'm1'), e(cty, 'm2'), e(cty, 'm3')] })
  // Dòng compaction mới nhất không tính; dòng turn mới nhất là m3.
  await api.deps.systemDb.insert(schema.usageRecord).values([
    turn(bot, orgId, `${cty.id}/m2`, '2026-11-03T05:00:00Z'),
    turn(bot, orgId, `${cty.id}/m3`, '2026-11-03T06:00:00Z'),
    turn(bot, orgId, `${cty.id}/m1`, '2026-11-03T07:00:00Z', 'compaction'),
  ])
  expect(await inUse(owner, bot.id)).toEqual(['m3'])
  // Bỏ m3 khỏi chuỗi: không lùi về dòng turn cũ hơn, không có model nào đang dùng.
  await owner.bots.setModels({ id: bot.id, chain: [e(cty, 'm1'), e(cty, 'm2')] })
  expect(await inUse(owner, bot.id)).toEqual([])
})

test('bots.models: inUse rỗng khi bot chưa chạy lượt nào, không báo model đầu là đang dùng', async () => {
  const bot = await newBot(owner, kho)
  await owner.bots.setModels({ id: bot.id, chain: [e(cty, 'm1'), e(cty, 'm2')] })
  expect(await inUse(owner, bot.id)).toEqual([])
  // Chỉ có dòng compaction thì vẫn chưa chạy lượt nào.
  await api.deps.systemDb.insert(schema.usageRecord).values(turn(bot, (await owner.me.get()).org.id, `${cty.id}/m1`, '2026-11-03T05:00:00Z', 'compaction'))
  expect(await inUse(owner, bot.id)).toEqual([])
})

/** Đặt các dòng model_rest của tổ chức trong lúc chạy `fn`, xong thì xoá. */
async function withRests<T>(rows: Array<{ key: string; credentialId: string; until: number; kind: 'limit' | 'auth' }>, fn: () => Promise<T>): Promise<T> {
  const orgId = (await owner.me.get()).org.id
  for (const r of rows) await putRest(api.deps.systemDb, { orgId, ...r })
  try { return await fn() } finally { for (const r of rows) await dropRest(api.deps.systemDb, orgId, r.key) }
}

test('bots.models: restUntil đọc từ bảng model_rest, theo credential hoặc theo model, chọn giờ muộn hơn', async () => {
  const bot = await newBot(owner, kho)
  await owner.bots.setModels({ id: bot.id, chain: [e(cty, 'm1'), e(cty, 'm2'), e(cty, 'm3'), e(cty, 'm4')] })
  const t1 = Date.now() + 60_000, t2 = Date.now() + 120_000
  const chain = await withRests([
    { key: cty.id, credentialId: cty.id, until: t1, kind: 'auth' }, { key: `${cty.id}/m2`, credentialId: cty.id, until: t2, kind: 'limit' }, { key: `${cty.id}/m3`, credentialId: cty.id, until: Date.now() - 1000, kind: 'limit' },
  ], async () => (await owner.bots.models({ id: bot.id })).chain)
  // m1 chỉ nghỉ theo credential, m2 nghỉ theo cả hai nên lấy giờ muộn, m3 có khoá nhưng giờ đã qua.
  expect(chain.map((x) => x.restUntil?.getTime() ?? null)).toEqual([t1, t2, t1, t1])
  // Loại nghỉ đi theo giờ được chọn: khoá hỏng hay hết lượt.
  expect(chain.map((x) => x.restKind)).toEqual(['auth', 'limit', 'auth', 'auth'])
  // Không còn hỏi runtime: runner tắt vẫn thấy nghỉ.
  expect(runtimeCalls(api).some(([k]) => k === 'modelRests')).toBe(false)
})

test('bots.models: chatOnly theo kết quả thử công cụ còn hạn', async () => {
  const bot = await newBot(owner, kho)
  await owner.bots.setModels({ id: bot.id, chain: [e(cty, 'm1'), e(cty, 'm2'), e(cty, 'm3')] })
  const now = Date.now()
  await api.deps.systemDb.update(schema.modelCredential).set({ toolsOk: { m1: { ok: false, at: now }, m2: { ok: true, at: now }, m3: { ok: false, at: now - 8 * 24 * 3600_000 } } }).where(eq(schema.modelCredential.id, cty.id))
  try {
    expect((await owner.bots.models({ id: bot.id })).chain.map((x) => x.chatOnly)).toEqual([true, false, false])
  } finally { await api.deps.systemDb.update(schema.modelCredential).set({ toolsOk: {} }).where(eq(schema.modelCredential.id, cty.id)) }
})

test('overview: credential đang nghỉ có restUntil và restKind; mức dùng 92% chưa nghỉ thì nearLimit', async () => {
  const until = Date.now() + 3600_000
  await api.deps.systemDb.update(schema.modelCredential).set({ planUsage: { shortPercent: 92, shortResetAt: 0, weekPercent: 10, weekResetAt: 0 } }).where(eq(schema.modelCredential.id, cty.id))
  try {
    const before = (await owner.models.overview()).credentials.find((c) => c.id === cty.id)!
    expect(before).toMatchObject({ restUntil: null, restKind: null, nearLimit: true })
    const during = await withRests([{ key: cty.id, credentialId: cty.id, until, kind: 'limit' }, { key: `${cty.id}/m2`, credentialId: cty.id, until: until + 1000, kind: 'auth' }], async () => (await owner.models.overview()).credentials.find((c) => c.id === cty.id)!)
    // Chỉ dòng nghỉ cả credential lên thẻ; đã nghỉ thì không hiện "Gần hết".
    expect(during.restUntil?.getTime()).toBe(until)
    expect(during).toMatchObject({ restKind: 'limit', nearLimit: false })
  } finally { await api.deps.systemDb.update(schema.modelCredential).set({ planUsage: null }).where(eq(schema.modelCredential.id, cty.id)) }
})

test('setModels: hai tài khoản khác nhau cùng một gói thì từ chối; hai model của cùng tài khoản gói thì được', async () => {
  const orgId = (await owner.me.get()).org.id, ownerId = (await owner.me.get()).user.id
  const plan = (id: string) => ({ id, orgId, ownerId, label: `ChatGPT ${id}`, baseUrl: mock.url, apiKey: 'x', authKind: 'chatgpt', models: ['g1', 'g2'] })
  const g1 = { id: `gpt-a-${n}` }, g2 = { id: `gpt-b-${n}` }
  await api.deps.systemDb.insert(schema.modelCredential).values([plan(g1.id), plan(g2.id)])
  const bot = await newBot(owner, kho)
  await owner.bots.setModels({ id: bot.id, chain: [e(cty, 'm1')] })
  await expect(owner.bots.setModels({ id: bot.id, chain: [e(cty, 'm1'), e(g1, 'g1'), e(g2, 'g1')] })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Mỗi gói chỉ dùng một tài khoản trong chuỗi.' })
  expect(await ids(owner, bot.id)).toEqual([`${cty.id}/m1`])
  await owner.bots.setModels({ id: bot.id, chain: [e(cty, 'm1'), e(g1, 'g1'), e(g1, 'g2')] })
  expect(await ids(owner, bot.id)).toEqual([`${cty.id}/m1`, `${g1.id}/g1`, `${g1.id}/g2`])
})

test('bots.models: offLabel là tên nhà cung cấp khi công ty đã tắt, không lộ URL và khoá', async () => {
  const aris = await arisOf(ha)
  const own = await connectOwn(ha, 'OpenRouter')
  await ha.bots.setModels({ id: aris.id, chain: [e(own, 'p1'), e(cty, 'm1')] })
  expect((await ha.bots.models({ id: aris.id })).chain.map((x) => x.offLabel)).toEqual([null, null])
  await owner.models.setPersonalPolicy({ allow: false })
  try {
    const got = await ha.bots.models({ id: aris.id })
    expect(got.chain.map((x) => [x.usable, x.offLabel])).toEqual([[false, 'OpenRouter'], [true, null]])
    expect(JSON.stringify(got)).not.toMatch(new RegExp(`${mock.url}|sk-rieng`))
  } finally { await owner.models.setPersonalPolicy({ allow: true }) }
  expect((await ha.bots.models({ id: aris.id })).chain.map((x) => x.offLabel)).toEqual([null, null])
})

test('bots.update chỉ gửi một trong hai trường model: BAD_REQUEST theo cả hai chiều, bot không đổi', async () => {
  const bot = await newBot(owner, kho)
  const row = async () => (await owner.bots.list({ spaceId: kho })).find((b) => b.id === bot.id)!
  // Bot chưa có model: gửi lẻ một trường sẽ để lại (nhà cung cấp, null) hoặc (null, model).
  await expect(owner.bots.update({ id: bot.id, patch: { modelProvider: cty.id } })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await expect(owner.bots.update({ id: bot.id, patch: { modelId: 'm1' } })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  expect(await row()).toMatchObject({ modelProvider: null, modelId: null })
  // Bot đã có model: xoá một nửa cũng bị từ chối, chuỗi giữ nguyên.
  await owner.bots.setModels({ id: bot.id, chain: [e(cty, 'm1'), e(cty, 'm2')] })
  await expect(owner.bots.update({ id: bot.id, patch: { modelProvider: null } })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await expect(owner.bots.update({ id: bot.id, patch: { modelId: null } })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  expect(await row()).toMatchObject({ modelProvider: cty.id, modelId: 'm1' })
  expect(await ids(owner, bot.id)).toEqual([`${cty.id}/m1`, `${cty.id}/m2`])
  // Gửi đủ cả hai (kể cả cùng null) vẫn được.
  expect(await owner.bots.update({ id: bot.id, patch: { modelId: 'm2' } })).toMatchObject({ modelProvider: cty.id, modelId: 'm2' })
  expect(await owner.bots.update({ id: bot.id, patch: { modelProvider: null, modelId: null } })).toMatchObject({ modelProvider: null, modelId: null })
})

test('setModels: credentialId là chuỗi "null" không được coi là dòng đã xoá; bị từ chối, chuỗi và cột model đầu không đổi', async () => {
  const aris = await arisOf(bao)
  const own = await connectOwn(bao, 'Bảo trùng khoá')
  await bao.bots.setModels({ id: aris.id, chain: [e(cty, 'm2'), e(own, 'p1')] })
  await bao.models.remove({ credentialId: own.id })
  // Chuỗi đang có dòng đã xoá thật (null/p1); "null" dạng chuỗi trùng khoá nối chữ nhưng không phải dòng đó.
  const fake = { credentialId: 'null', modelId: 'p1' }
  await expect(bao.bots.setModels({ id: aris.id, chain: [e(cty, 'm2'), fake] })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: NOT_USABLE })
  await expect(bao.bots.setModels({ id: aris.id, chain: [fake, e(cty, 'm2')] })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: NOT_USABLE })
  expect(await ids(bao, aris.id)).toEqual([`${cty.id}/m2`, 'null/p1'])
  expect((await bao.bots.list({ spaceId: aris.spaceId })).find((b) => b.id === aris.id)).toMatchObject({ modelProvider: cty.id, modelId: 'm2' })
  await bao.bots.setModels({ id: aris.id, chain: [e(cty, 'm1')] })
})

test('overview: personalOffBots đếm bot sẽ không còn model nào nếu tắt nhà cung cấp riêng', async () => {
  const count = async () => (await admin.models.overview()).personalOffBots
  const base = await count()
  const hq = await personal(bao)
  const solo = await arisOf(bao), mixed = await arisOf(ha), company = await newBot(owner, kho), archived = await newBot(bao, hq.id)
  const own1 = await connectOwn(bao, 'Bảo hai riêng một'), own2 = await connectOwn(bao, 'Bảo hai riêng hai'), mine = await connectOwn(ha, 'Hà riêng trộn')
  await bao.bots.setModels({ id: solo.id, chain: [e(own1, 'p1'), e(own2, 'p1')] })
  await ha.bots.setModels({ id: mixed.id, chain: [e(mine, 'p1'), e(cty, 'm1')] })
  await owner.bots.setModels({ id: company.id, chain: [e(cty, 'm1')] })
  // Chỉ bot toàn model riêng mới đếm: chuỗi có model công ty ở bất kỳ vị trí nào vẫn chạy tiếp.
  expect(await count()).toBe(base + 1)
  // Bot đã lưu trữ không đếm dù chuỗi toàn model riêng.
  await bao.bots.setModels({ id: archived.id, chain: [e(own1, 'p1'), e(own2, 'p1')] })
  expect(await count()).toBe(base + 2)
  await bao.bots.remove({ id: archived.id, memory: 'delete' })
  expect(await count()).toBe(base + 1)
  // Nhà cung cấp riêng đã xoá thì dòng đó không còn là model riêng; chuỗi đổi sang model công ty cũng không đếm.
  await admin.models.remove({ credentialId: own1.id })
  await admin.models.remove({ credentialId: own2.id })
  await bao.bots.setModels({ id: solo.id, chain: [e(cty, 'm1')] })
  expect(await count()).toBe(base)
})
