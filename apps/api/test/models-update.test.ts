import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { startMockGateway, type MockGateway } from '@aris/testkit'
import { schema } from '@aris/db'
import { rpcClient, runtimeCalls, seedRunner, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi, mock: MockGateway
let owner: ReturnType<typeof rpcClient>, ha: ReturnType<typeof rpcClient>, stranger: ReturnType<typeof rpcClient>
beforeAll(async () => {
  mock = await startMockGateway(); api = await startTestApi()
  owner = rpcClient(api, await api.signUp('sep@anphat.vn', 'Sếp'))
  await owner.members.invite({ email: 'ha@anphat.vn', role: 'member' })
  ha = rpcClient(api, await api.signUp('ha@anphat.vn', 'Lê Thu Hà'))
  stranger = rpcClient(api, await api.signUp('la@khac.vn', 'Người Lạ'))
  mock.script({ when: (r) => r.auth === 'Bearer sk-hong-0000', reply: { status: 401 } })
  mock.script({ when: (r) => r.model === 'khong-co', reply: { status: 404 } })
})
afterAll(async () => { await api?.close(); await mock?.close() })

const add = (c: typeof owner, models: string[], scope: 'org' | 'personal' = 'org') => c.models.connect({ label: 'Hãng X', baseUrl: mock.url, apiKey: 'sk-cu-1111', models, scope })
const rowOf = async (id: string) => (await api.deps.systemDb.select().from(schema.modelCredential).where(eq(schema.modelCredential.id, id)))[0]!
/** Sửa từ danh sách đang lưu, như form vừa mở. */
const edit = async (c: typeof owner, i: { credentialId: string; apiKey?: string; models: string[]; detach?: boolean }) => c.models.update({ ...i, from: (await rowOf(i.credentialId)).models })
const callsOf = (name: string) => runtimeCalls(api).filter(([k]) => k === name).length
const personalBot = async (c: typeof owner) => {
  const sp = (await c.spaces.list()).find((s) => s.isPersonal)!
  return (await c.bots.list({})).find((b) => b.spaceId === sp.id)!
}

test('đổi khoá: gateway dùng khoá mới ngay, bot giữ model, không tắt runner, xoá nghỉ, không trả khoá', async () => {
  const cred = await add(owner, ['mock-a'])
  const bot = await personalBot(owner)
  await owner.bots.update({ id: bot.id, patch: { modelProvider: cred.id, modelId: 'mock-a' } })
  const changed = callsOf('modelsChanged'), checked = callsOf('modelChecked')
  const out = await edit(owner, { credentialId: cred.id, apiKey: 'sk-moi-2222', models: ['mock-a'] })
  expect(out).toMatchObject({ id: cred.id, models: ['mock-a'] })
  expect(JSON.stringify(out)).not.toContain('sk-moi')
  expect((await owner.models.overview()).credentials.find((c) => c.id === cred.id)).toMatchObject({ keyHint: '2222', status: 'ok' })
  expect((await owner.bots.list({})).find((b) => b.id === bot.id)).toMatchObject({ modelProvider: cred.id, modelId: 'mock-a' })
  expect(callsOf('modelsChanged')).toBe(changed)
  expect(callsOf('modelChecked')).toBe(checked + 1)
  const token = await seedRunner(api, { orgId: (await owner.me.get()).org.id, spaceId: bot.spaceId })
  const res = await api.request('/llm/v1/chat/completions', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ model: `${cred.id}/mock-a`, messages: [{ role: 'user', content: 'chào' }] }) })
  expect(res.status).toBe(200)
  expect(mock.requests.at(-1)).toMatchObject({ auth: 'Bearer sk-moi-2222' })
})

test('khoá mới hỏng hay model mới không dùng được: giữ nguyên khoá và danh sách cũ', async () => {
  const cred = await add(owner, ['mock-a'])
  const before = await rowOf(cred.id)
  await expect(edit(owner, { credentialId: cred.id, apiKey: 'sk-hong-0000', models: ['mock-a'] })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Khoá API không đúng hoặc đã bị thu hồi.' })
  await expect(edit(owner, { credentialId: cred.id, models: ['mock-a', 'khong-co'] })).rejects.toMatchObject({ message: 'Không dùng được model khong-co.' })
  expect(await rowOf(cred.id)).toEqual(before)
})

test('available và thêm model dùng khoá đang lưu; chỉ thử công cụ model mới', async () => {
  const cred = await add(owner, ['mock-a'])
  const seen = mock.requests.length
  expect((await owner.models.available({ credentialId: cred.id })).models.map((m) => m.id)).toEqual(['mock-a', 'mock-b'])
  const changed = callsOf('modelsChanged')
  expect(await edit(owner, { credentialId: cred.id, models: ['mock-a', 'text-only'] })).toMatchObject({ models: ['mock-a', 'text-only'], noTools: ['text-only'] })
  const sent = mock.requests.slice(seen)
  expect(sent.length).toBeGreaterThan(0)
  expect(sent.every((r) => r.auth === 'Bearer sk-cu-1111' && r.model !== 'mock-a')).toBe(true)
  expect(callsOf('modelsChanged')).toBe(changed + 1)
  expect((await rowOf(cred.id)).keyHint).toBe('1111')
})

test('bỏ model đang dùng: hỏi trước, xác nhận thì bot chạy model kế, chủ được báo; thêm lại thì về như cũ', async () => {
  const cred = await add(owner, ['m1', 'm2', 'm3'])
  const bot = await personalBot(ha)
  await ha.bots.setModels({ id: bot.id, chain: [{ credentialId: cred.id, modelId: 'm1' }, { credentialId: cred.id, modelId: 'm2' }] })
  const org = (await owner.me.get()).org.id
  await api.deps.systemDb.insert(schema.orgPolicy).values({ orgId: org, helperModel: `${cred.id}/m1` }).onConflictDoUpdate({ target: schema.orgPolicy.orgId, set: { helperModel: `${cred.id}/m1` } })
  // Model không bot nào dùng thì bỏ luôn, không hỏi.
  expect((await edit(owner, { credentialId: cred.id, models: ['m1', 'm2'] })).models).toEqual(['m1', 'm2'])
  const ask = edit(owner, { credentialId: cred.id, models: ['m2'] })
  await expect(ask).rejects.toMatchObject({ code: 'PRECONDITION_FAILED', message: expect.stringMatching(/1 bot .* chạy bằng model còn lại\. .*Model phụ/) })
  expect((await rowOf(cred.id)).models).toEqual(['m1', 'm2'])
  expect((await edit(owner, { credentialId: cred.id, models: ['m2'], detach: true })).models).toEqual(['m2'])
  expect(JSON.stringify((await ha.threads.history({ botId: bot.id })).messages.at(-1))).toContain(`${bot.name} chạy bằng m2.`)
  await ha.threads.send({ botId: bot.id, text: 'chào', clientNonce: 'n-sau-khi-bo' })
  await expect(edit(owner, { credentialId: cred.id, models: ['mock-a'] })).rejects.toMatchObject({ message: expect.stringContaining('1 bot sẽ không còn model nào') })
  await edit(owner, { credentialId: cred.id, models: ['m1', 'm2'] })
  expect((await ha.bots.list({})).find((b) => b.id === bot.id)).toMatchObject({ modelProvider: cred.id, modelId: 'm1' })
})

test('quyền: thành viên không sửa được của công ty, công ty khác không thấy, chủ sửa được của mình, admin không sửa được khoá riêng', async () => {
  const org = await add(owner, ['mock-a']), mine = await add(ha, ['mock-a'], 'personal')
  await expect(edit(ha, { credentialId: org.id, models: ['mock-b'] })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(ha.models.available({ credentialId: org.id })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(edit(stranger, { credentialId: org.id, models: ['mock-b'] })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(edit(owner, { credentialId: mine.id, models: ['mock-b'] })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(owner.models.available({ credentialId: mine.id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect((await edit(ha, { credentialId: mine.id, models: ['mock-a', 'mock-b'] })).models).toEqual(['mock-a', 'mock-b'])
})

test('gói đăng nhập không sửa ở đây', async () => {
  const cred = await add(owner, ['mock-a'])
  await api.deps.systemDb.update(schema.modelCredential).set({ authKind: 'chatgpt' }).where(eq(schema.modelCredential.id, cred.id))
  await expect(edit(owner, { credentialId: cred.id, apiKey: 'sk-khac-3333', models: ['mock-a'] })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await expect(owner.models.available({ credentialId: cred.id })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
})

test('form mở từ trước khi người khác sửa: báo CONFLICT, không ghi đè', async () => {
  const cred = await add(owner, ['mock-a'])
  await edit(owner, { credentialId: cred.id, models: ['mock-a', 'mock-b'] })
  await expect(owner.models.update({ credentialId: cred.id, apiKey: 'sk-moi-4444', from: ['mock-a'], models: ['mock-a'] })).rejects.toMatchObject({ code: 'CONFLICT' })
  expect(await rowOf(cred.id)).toMatchObject({ models: ['mock-a', 'mock-b'], keyHint: '1111' })
})

test('bot chọn model đúng lúc đang thử khoá: vẫn hỏi lại, chưa đổi gì', async () => {
  const cred = await add(owner, ['mock-a', 'mock-b'])
  const bot = await personalBot(ha)
  mock.script({ when: (r) => r.auth === 'Bearer sk-cham-5555', delayMs: 1500, reply: { text: 'ok' } })
  const seen = mock.requests.length
  const pending = edit(owner, { credentialId: cred.id, apiKey: 'sk-cham-5555', models: ['mock-a'] })
  const settled = expect(pending).rejects.toMatchObject({ code: 'PRECONDITION_FAILED', message: expect.stringContaining('1 bot') })
  await vi.waitFor(() => expect(mock.requests.length).toBeGreaterThan(seen))
  await ha.bots.update({ id: bot.id, patch: { modelProvider: cred.id, modelId: 'mock-b' } })
  await settled
  expect(await rowOf(cred.id)).toMatchObject({ models: ['mock-a', 'mock-b'], keyHint: '1111' })
})

test('runtime lỗi sau khi đã lưu: lần sửa vẫn thành công', async () => {
  const cred = await add(owner, ['mock-a'])
  const failing = vi.spyOn(api.deps.runtime, 'modelsChanged').mockRejectedValueOnce(new Error('runtime tắt'))
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    expect((await edit(owner, { credentialId: cred.id, models: ['mock-a', 'mock-b'] })).models).toEqual(['mock-a', 'mock-b'])
    expect(failing).toHaveBeenCalledOnce()
  } finally { failing.mockRestore(); logged.mockRestore() }
})

test('tên model gõ sai không lưu được, kể cả không phải model đầu; tên đúng ngoài danh sách của hãng vẫn lưu được', async () => {
  mock.script({ when: (r) => r.model === 'sai-ten', reply: { status: 400 } })
  mock.script({ when: (r) => r.model === 'hang-ban', reply: { status: 500 } })
  const rows = async () => (await api.deps.systemDb.select().from(schema.modelCredential)).length
  const count = await rows()
  await expect(add(owner, ['mock-a', 'khong-co', 'ngoai-danh-sach', 'sai-ten'])).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Không dùng được model khong-co, sai-ten.' })
  expect(await rows()).toBe(count)
  const cred = await add(owner, ['mock-a'])
  await expect(edit(owner, { credentialId: cred.id, models: ['mock-a', 'mock-b', 'khong-co'] })).rejects.toMatchObject({ message: 'Không dùng được model khong-co.' })
  await expect(edit(owner, { credentialId: cred.id, apiKey: 'sk-moi-7777', models: ['mock-a', 'khong-co'] })).rejects.toMatchObject({ message: 'Không dùng được model khong-co.' })
  expect(await rowOf(cred.id)).toMatchObject({ models: ['mock-a'], keyHint: '1111' })
  // Hãng đang bận không có nghĩa là tên sai.
  expect((await edit(owner, { credentialId: cred.id, models: ['mock-a', 'mock-b', 'ngoai-danh-sach', 'hang-ban'] })).models).toEqual(['mock-a', 'mock-b', 'ngoai-danh-sach', 'hang-ban'])
})

test('đổi khoá không bị chặn bởi model cũ mà hãng đã ngừng', async () => {
  const cred = await add(owner, ['mock-a', 'sap-ngung'])
  mock.script({ when: (r) => r.model === 'sap-ngung', reply: { status: 404 } })
  await edit(owner, { credentialId: cred.id, apiKey: 'sk-moi-8888', models: ['mock-a', 'sap-ngung'] })
  expect(await rowOf(cred.id)).toMatchObject({ models: ['mock-a', 'sap-ngung'], keyHint: '8888' })
})

test('hãng không có danh sách model, model đòi max_completion_tokens: tên đúng vẫn lưu được, tên sai vẫn bị chặn', async () => {
  const server = createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', () => {
      const out = (status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }
      if (req.method === 'GET') return out(404, {})
      const { model } = JSON.parse(raw) as { model: string }
      if (model === 'doi-tham-so') return out(400, { error: { message: "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead." } })
      if (model === 'sai') return out(400, { error: { message: 'Model Not Exist' } })
      out(200, { choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }] })
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  try {
    const connect = (models: string[]) => owner.models.connect({ label: 'Proxy', baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, apiKey: 'sk-px', models })
    expect((await connect(['m', 'doi-tham-so'])).models).toEqual(['m', 'doi-tham-so'])
    await expect(connect(['m', 'doi-tham-so', 'sai'])).rejects.toMatchObject({ message: 'Không dùng được model sai.' })
  } finally { server.closeAllConnections(); server.close() }
})
