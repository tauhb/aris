import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { startMockGateway, type MockGateway } from '@aris/testkit'
import type { ModelEgressPolicy } from '@aris/contracts/model-egress'
import { schema, seal } from '@aris/db'
import { rpcClient, seedRunner, startTestApi, type TestApi, runtimeCalls } from './helpers.ts'

let api: TestApi, mock: MockGateway, a: ReturnType<typeof rpcClient>, b: ReturnType<typeof rpcClient>
beforeAll(async () => {
  mock = await startMockGateway(); api = await startTestApi()
  a = rpcClient(api, await api.signUp('a@anphat.vn', 'Minh Anh'))
  b = rpcClient(api, await api.signUp('b@khac.vn', 'Người Khác'))
})
afterAll(async () => { await api?.close(); await mock?.close() })

test('models.connect kiểm tra endpoint, không trả khoá, báo runtime nạp lại', async () => {
  const cred = await a.models.connect({ label: 'DeepSeek', baseUrl: mock.url, apiKey: 'sk-that', models: ['mock-a'] })
  expect(cred).toEqual({ id: expect.any(String), label: 'DeepSeek', baseUrl: mock.url, models: ['mock-a'], scope: 'org', spaceId: null, active: true, deepseek: false , authKind: 'api_key', planOwnerName: null, noTools: [] })
  expect(JSON.stringify(await a.models.list())).not.toContain('sk-that')
  expect(runtimeCalls(api).some(([k]) => k === 'modelsChanged')).toBe(true)
})

test('models.connect từ chối endpoint không phản hồi', async () => {
  await expect(a.models.connect({ label: 'Hỏng', baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'x', models: ['m'] })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
})

test('gateway: token runner hợp lệ → chuyển tiếp với khoá thật, đổi model về tên gốc', async () => {
  const me = await a.me.get(); const [sp] = await a.spaces.list(); const [cred] = await a.models.list()
  const token = await seedRunner(api, { orgId: me.org.id, spaceId: sp.id })
  const res = await api.request('/llm/v1/chat/completions', {
    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model: `${cred.id}/mock-a`, stream: true, messages: [{ role: 'user', content: 'xin chào' }] }),
  })
  expect(res.status).toBe(200)
  expect(await res.text()).toContain('OK: xin chào')
  expect(mock.requests.at(-1)).toMatchObject({ auth: 'Bearer sk-that', model: 'mock-a' })
})

test('gateway: token sai → 401; credential của tổ chức khác → 404', async () => {
  const bad = await api.request('/llm/v1/chat/completions', { method: 'POST', headers: { authorization: 'Bearer sai', 'content-type': 'application/json' }, body: '{}' })
  expect(bad.status).toBe(401)
  const meB = await b.me.get(); const [spB] = await b.spaces.list(); const [credA] = await a.models.list()
  const tokenB = await seedRunner(api, { orgId: meB.org.id, spaceId: spB.id })
  const cross = await api.request('/llm/v1/chat/completions', {
    method: 'POST', headers: { authorization: `Bearer ${tokenB}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model: `${credA.id}/mock-a`, messages: [] }),
  })
  expect(cross.status).toBe(404)
})
test('preflight: khoá sai → báo khoá; model không có → báo model', async () => {
  mock.script({ when: (r) => r.auth === 'Bearer sai', reply: { status: 401 } })
  mock.script({ when: (r) => r.model === 'khong-co', reply: { status: 404 } })
  await expect(a.models.connect({ label: 'X', baseUrl: mock.url, apiKey: 'sai', models: ['mock-a'] })).rejects.toMatchObject({ message: 'Khoá API không đúng hoặc đã bị thu hồi.' })
  await expect(a.models.connect({ label: 'X', baseUrl: mock.url, apiKey: 'dung', models: ['khong-co'] })).rejects.toMatchObject({ message: 'Không dùng được model khong-co.' })
})

test('probe trả danh sách model của endpoint', async () => {
  expect(await a.models.probe({ baseUrl: mock.url, apiKey: 'dung' })).toEqual({ models: [{ id: 'mock-a', contextLength: null }, { id: 'mock-b', contextLength: null }] })
})

test('gateway: model lỗi 503 thì trả nguyên 503, không tự chuyển', async () => {
  const cred = await a.models.connect({ label: 'Hai model', baseUrl: mock.url, apiKey: 'dung', models: ['mock-a', 'mock-b'] })
  mock.script({ when: (r) => r.model === 'mock-a' && r.lastUserText === 'thử 503', reply: { status: 503 } })
  const me = await a.me.get(); const [sp] = await a.spaces.list()
  const token = await seedRunner(api, { orgId: me.org.id, spaceId: sp.id })
  const before = mock.requests.length
  const res = await api.request('/llm/v1/chat/completions', {
    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model: `${cred.id}/mock-a`, stream: true, messages: [{ role: 'user', content: 'thử 503' }] }),
  })
  expect(res.status).toBe(503)
  expect(res.headers.get('x-aris-model')).toBeNull()
  await res.text()
  // Chỉ một lần gọi lên nhà cung cấp, và là model được hỏi.
  expect(mock.requests.slice(before).map((r) => r.model)).toEqual(['mock-a'])
})

test('gateway: model lỗi 429 trả nguyên 429, không có x-aris-model, chỉ gọi một lần', async () => {
  const cred = (await a.models.list()).find((c) => c.label === 'Hai model')!
  mock.script({ when: (r) => r.model === 'mock-a' && r.lastUserText === 'thử 429', reply: { status: 429 } })
  const me = await a.me.get(); const [sp] = await a.spaces.list()
  const token = await seedRunner(api, { orgId: me.org.id, spaceId: sp.id })
  const before = mock.requests.length
  const res = await api.request('/llm/v1/chat/completions', {
    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model: `${cred.id}/mock-a`, stream: true, messages: [{ role: 'user', content: 'thử 429' }] }),
  })
  expect(res.status).toBe(429)
  expect(res.headers.get('x-aris-model')).toBeNull()
  expect(res.headers.get('content-type')).toContain('application/json')
  expect(await res.json()).toMatchObject({ error: { message: expect.any(String) } })
  expect(mock.requests.slice(before).map((r) => r.model)).toEqual(['mock-a'])
})

test('gateway: nhà cung cấp từ chối khoá (401, 403) thì body được thay bằng câu chung, không để lộ ký tự khoá lọt qua chat', async () => {
  const me = await a.me.get(); const [sp] = await a.spaces.list()
  const cred = await a.models.connect({ label: 'Echo khoá', baseUrl: mock.url, apiKey: 'sk-that-abcdef-9999', models: ['mock-a'] })
  const token = await seedRunner(api, { orgId: me.org.id, spaceId: sp.id })
  const saved = api.deps.env.modelEgress
  try {
    for (const status of [401, 403]) {
      api.deps.env.modelEgress = { ...saved, fetch: (async () => new Response(JSON.stringify({ error: { message: 'Incorrect API key provided: sk-that-abc***9999', echo: 'Bearer sk-that-abcdef-9999' } }), { status, headers: { 'content-type': 'application/json' } })) as never }
      const res = await api.request('/llm/v1/chat/completions', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ model: `${cred.id}/mock-a`, stream: true, messages: [{ role: 'user', content: 'x' }] }) })
      const text = await res.text()
      expect(res.status).toBe(status)
      expect(text).not.toContain('sk-that')
      expect(JSON.parse(text)).toEqual({ error: { message: expect.stringContaining('Nhà cung cấp từ chối khoá API') } })
    }
  } finally { api.deps.env.modelEgress = saved }
})

test('gateway: tham số suy luận của DeepSeek không sang nhà cung cấp khác', async () => {
  const me = await a.me.get(); const [sp] = await a.spaces.list()
  const cred = await a.models.connect({ label: 'Khác', baseUrl: mock.url, apiKey: 'sk-khac', models: ['mock-a', 'mock-b'] })
  const token = await seedRunner(api, { orgId: me.org.id, spaceId: sp.id })
  const res = await api.request('/llm/v1/chat/completions', {
    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model: `${cred.id}/mock-a`, stream: true, thinking: { type: 'enabled' }, reasoning_effort: 'max', messages: [{ role: 'user', content: 'thử suy luận' }] }),
  })
  expect(res.status).toBe(200)
  await res.text()
  const body = mock.requests.at(-1)!.body
  expect(body.model).toBe('mock-a')
  expect(body).not.toHaveProperty('thinking')
  expect(body).not.toHaveProperty('reasoning_effort')
})

test('gateway: kết nối DeepSeek thật giữ nguyên tham số suy luận', async () => {
  const me = await a.me.get(); const [sp] = await a.spaces.list()
  const [row] = await api.deps.systemDb.select().from(schema.modelCredential).limit(1)
  const db = api.deps.systemDb
  let sent: Record<string, unknown> | undefined
  const egress = api.deps.env.modelEgress
  api.deps.env.modelEgress = { ...egress, fetch: async (_url, init) => {
    sent = JSON.parse(String(init.body))
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }) as never
  } }
  try {
    await db.insert(schema.modelCredential).values({ id: 'ds-that', orgId: me.org.id, ownerId: row!.ownerId, label: 'DS', baseUrl: 'https://api.deepseek.com/v1', apiKey: seal(api.deps.env.masterKey, 'sk-ds', 'model_credential:ds-that'), models: ['deepseek-pro'] })
    const token = await seedRunner(api, { orgId: me.org.id, spaceId: sp.id })
    const res = await api.request('/llm/v1/chat/completions', {
      method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'ds-that/deepseek-pro', thinking: { type: 'enabled' }, reasoning_effort: 'max', messages: [] }),
    })
    expect(res.status).toBe(200)
    expect(sent).toMatchObject({ model: 'deepseek-pro', thinking: { type: 'enabled' }, reasoning_effort: 'max' })
  } finally {
    api.deps.env.modelEgress = egress
    await db.delete(schema.modelCredential).where(eq(schema.modelCredential.id, 'ds-that'))
  }
})

test('overview: model kèm bot đang dùng, token tháng này; check và remove', async () => {
  const cred = (await a.models.list()).find((c) => c.label === 'Hai model')!
  const [bot] = await a.bots.list({})
  await a.bots.update({ id: bot.id, patch: { modelProvider: cred.id, modelId: 'mock-a' } })
  const me = await a.me.get(); const [sp] = await a.spaces.list()
  await api.deps.systemDb.insert(schema.usageRecord).values({ orgId: me.org.id, spaceId: sp.id, botId: bot.id, model: `${cred.id}/mock-a`, inputTokens: 1200, outputTokens: 34 })
  const o = (await a.models.overview()).credentials.find((c) => c.id === cred.id)!
  expect(o.status).toBe('ok')
  expect(o.models[0]).toMatchObject({ id: 'mock-a', tokensThisMonth: 1234, bots: [{ id: bot.id, name: bot.name }] })
  expect(o.models[0]).not.toHaveProperty('fallback')
  expect(await a.models.check({ credentialId: cred.id })).toEqual({ ok: true, message: null, tools: { "mock-a": true, "mock-b": true } })
  await expect(a.models.remove({ credentialId: cred.id })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' })
})

test('mức suy luận của bot: giá trị lạ bị từ chối, high lưu được, null trả về mặc định', async () => {
  const [sp] = await a.spaces.list()
  const bot = await a.bots.create({ spaceId: sp.id, name: 'Suy Luận', mascot: 'lam' })
  await expect(a.bots.update({ id: bot.id, patch: { thinking: 'abc' as never } })).rejects.toBeTruthy()
  expect((await a.bots.update({ id: bot.id, patch: { thinking: 'high' } })).thinking).toBe('high')
  expect((await a.bots.update({ id: bot.id, patch: { thinking: null } })).thinking).toBeNull()
})

describe('chặn gọi vào mạng nội bộ', () => {
  let saved: ModelEgressPolicy
  beforeEach(() => { saved = api.deps.env.modelEgress; api.deps.env.modelEgress = { internalHosts: [] } })
  afterEach(() => { api.deps.env.modelEgress = saved })
  const DENIED = 'Địa chỉ này không được phép'

  test.each(['/admin/users?x=', '/admin/keys#', '/v1'])('probe với %s không gọi ra và không lộ dữ liệu', async (path) => {
    const n = mock.requests.length
    await expect(a.models.probe({ baseUrl: `${mock.url.replace('/v1', '')}${path}`, apiKey: 'k' })).rejects.toThrow(DENIED)
    expect(mock.requests.length).toBe(n)
  })

  test('connect: cổng mở và cổng đóng cùng một câu báo, không dò được cổng', async () => {
    await expect(a.models.connect({ label: 'x', baseUrl: mock.url, apiKey: 'k', models: ['m'] })).rejects.toThrow(DENIED)
    await expect(a.models.connect({ label: 'x', baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'k', models: ['m'] })).rejects.toThrow(DENIED)
  })

  test('gateway với dòng cũ trỏ vào nội bộ: không gọi ra, không trả body', async () => {
    const me = await a.me.get(); const [sp] = await a.spaces.list()
    const token = await seedRunner(api, { orgId: me.org.id, spaceId: sp.id })
    await api.deps.systemDb.insert(schema.modelCredential).values({ id: 'noi-bo', orgId: me.org.id, ownerId: me.user.id, label: 'z', baseUrl: `${mock.url}/secret?y=`, apiKey: seal(api.deps.env.masterKey, 'k', 'model_credential:noi-bo'), models: ['m'] })
    const n = mock.requests.length
    const res = await api.request('/llm/v1/chat/completions', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ model: 'noi-bo/m', stream: true, messages: [] }) })
    expect(res.status).toBe(403)
    expect(await res.text()).toContain(DENIED)
    expect(mock.requests.length).toBe(n)
    await api.deps.systemDb.delete(schema.modelCredential).where(eq(schema.modelCredential.id, 'noi-bo'))
  })
})

describe('nhà cung cấp công ty và cá nhân', () => {
  let api2: TestApi, mock2: MockGateway
  let owner: ReturnType<typeof rpcClient>, admin: ReturnType<typeof rpcClient>, ha: ReturnType<typeof rpcClient>, bao: ReturnType<typeof rpcClient>
  const url = () => mock2.url
  const add = (c: typeof owner, scope?: 'org' | 'personal', label = 'X') => c.models.connect({ label, baseUrl: url(), apiKey: scope === 'org' || (!scope && c === admin) ? 'sk-khoa-cong-ty-1111' : 'sk-khoa-rieng-9999', models: ['mock-a'], scope })
  beforeAll(async () => {
    mock2 = await startMockGateway(); api2 = await startTestApi()
    owner = rpcClient(api2, await api2.signUp('sep@anphat.vn', 'Sếp'))
    await owner.members.invite({ email: 'admin@anphat.vn', role: 'admin' }); await owner.members.invite({ email: 'ha@anphat.vn', role: 'member' }); await owner.members.invite({ email: 'bao@anphat.vn', role: 'member' })
    admin = rpcClient(api2, await api2.signUp('admin@anphat.vn', 'Quản trị'))
    ha = rpcClient(api2, await api2.signUp('ha@anphat.vn', 'Lê Thu Hà'))
    bao = rpcClient(api2, await api2.signUp('bao@anphat.vn', 'Phạm Quốc Bảo'))
  })
  afterAll(async () => { await api2?.close(); await mock2?.close() })

  test('thành viên không thêm được cho công ty; mặc định thêm là của riêng mình', async () => {
    await expect(add(ha, 'org')).rejects.toMatchObject({ code: 'FORBIDDEN' })
    const mine = await add(ha, undefined, 'Riêng của Hà')
    expect(mine).toMatchObject({ scope: 'personal', active: true, baseUrl: url() })
    expect(await add(admin)).toMatchObject({ scope: 'org', spaceId: null })
  })

  test('người khác không thấy nhà cung cấp riêng; thành viên không thấy URL và khoá của công ty', async () => {
    const seen = await bao.models.list()
    expect(seen.map((c) => c.label)).toEqual(['X'])
    expect(seen[0]!.baseUrl).toBeNull()
    const ov = await bao.models.overview()
    expect(ov.credentials[0]).toMatchObject({ baseUrl: null, keyHint: null, canManage: false })
    expect(ov.others).toEqual([])
    expect(ov.canManageOrg).toBe(false)
    expect(JSON.stringify(await ha.models.overview())).toContain('Riêng của Hà')
  })

  test('admin thấy tên và số đếm của nhà cung cấp riêng, không thấy URL và khoá', async () => {
    const ov = await admin.models.overview()
    expect(ov.others).toEqual([{ id: expect.any(String), label: 'Riêng của Hà', ownerName: 'Lê Thu Hà', modelCount: 1, botCount: 0, botsLosingAll: 0 }])
    expect(ov.credentials.map((c) => c.label)).toEqual(['X'])
    expect(JSON.stringify(ov)).not.toContain('9999')
    expect(ov.others[0]).not.toHaveProperty('baseUrl')
  })

  test('quyền trên nhà cung cấp công ty và riêng', async () => {
    const [org] = await ha.models.list()
    const company = (await ha.models.list()).find((c) => c.scope === 'org')!
    const own = (await ha.models.list()).find((c) => c.scope === 'personal')!
    expect(org).toBeDefined()
    await expect(ha.models.remove({ credentialId: company.id })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(ha.models.check({ credentialId: company.id })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(bao.models.remove({ credentialId: own.id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(admin.models.check({ credentialId: own.id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    expect((await ha.models.check({ credentialId: own.id })).ok).toBe(true)
  })

  test('usage.report không lộ URL: thành viên không thấy URL công ty, admin không thấy URL riêng của người khác', async () => {
    const day = { grain: 'day' as const, from: '2026-11-03', to: '2026-11-03' }
    const byLabel = (r: Awaited<ReturnType<typeof ha.usage.report>>, label: string) => r.credentials.find((c) => c.label === label)
    const forHa = await ha.usage.report(day), forAdmin = await admin.usage.report(day)
    expect(byLabel(forHa, 'X')).toMatchObject({ baseUrl: null, scope: 'org' })
    expect(byLabel(forHa, 'Riêng của Hà')).toMatchObject({ baseUrl: url(), scope: 'personal' })
    expect(byLabel(forAdmin, 'X')).toMatchObject({ baseUrl: url(), scope: 'org' })
    expect(byLabel(forAdmin, 'Riêng của Hà')).toMatchObject({ baseUrl: null, scope: 'personal' })
    expect(JSON.stringify((await bao.usage.report(day)).credentials)).not.toContain(url())
  })

  test('bot không chọn được model riêng ở space chung, và gateway cũng chặn', async () => {
    const own = (await ha.models.list()).find((c) => c.scope === 'personal')!
    const space = await ha.spaces.create({ name: 'Kho' })
    const bot = await ha.bots.create({ spaceId: space.id, name: 'Kim', mascot: 'dev' })
    await expect(ha.bots.update({ id: bot.id, patch: { modelProvider: own.id, modelId: 'mock-a' } })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
    const me = await ha.me.get()
    const token = await seedRunner(api2, { orgId: me.org.id, spaceId: space.id })
    const res = await api2.request('/llm/v1/chat/completions', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ model: `${own.id}/mock-a`, stream: true, messages: [] }) })
    expect(res.status).toBe(404)
    const models = await (await api2.request('/llm/v1/models', { headers: { authorization: `Bearer ${token}` } })).json() as { data: Array<{ id: string }> }
    expect(models.data.map((m) => m.id)).not.toContain(`${own.id}/mock-a`)
  })

  test('công tắc: tắt thì ngừng dùng ngay, bật lại chạy tiếp không phải nhập khoá', async () => {
    await expect(ha.models.setPersonalPolicy({ allow: false })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    const own = (await ha.models.list()).find((c) => c.scope === 'personal')!
    const me = await ha.me.get(); const personal = (await ha.spaces.list()).find((s) => s.isPersonal)!
    const token = await seedRunner(api2, { orgId: me.org.id, spaceId: personal.id })
    const call = () => api2.request('/llm/v1/chat/completions', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ model: `${own.id}/mock-a`, stream: true, messages: [{ role: 'user', content: 'x' }] }) })
    expect((await call()).status).toBe(200)
    await admin.models.setPersonalPolicy({ allow: false })
    const n = mock2.requests.length
    const off = await call()
    expect(off.status).toBe(403)
    expect(await off.text()).toContain('Công ty đã tắt')
    expect(mock2.requests.length).toBe(n)
    await expect(add(ha, 'personal')).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect((await ha.models.list()).find((c) => c.id === own.id)!.active).toBe(false)
    const bots = await ha.bots.list({})
    const aris = bots.find((b) => b.spaceId === personal.id)!
    await ha.bots.update({ id: aris.id, patch: { modelProvider: (await ha.models.list()).find((c) => c.scope === 'org')!.id, modelId: 'mock-a' } })
    await admin.models.setPersonalPolicy({ allow: true })
    expect((await call()).status).toBe(200)
  })

  test('tắt thì gửi tin cho bot dùng model riêng báo rõ lý do', async () => {
    const own = (await bao.models.connect({ label: 'B', baseUrl: url(), apiKey: 'sk-khoa-bao-5678', models: ['mock-a'] }))
    const aris = (await bao.bots.list({}))[0]!
    await bao.bots.update({ id: aris.id, patch: { modelProvider: own.id, modelId: 'mock-a' } })
    await admin.models.setPersonalPolicy({ allow: false })
    await expect(bao.threads.send({ botId: aris.id, text: 'chào', clientNonce: 'n-tat' })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED', message: expect.stringContaining('Công ty đã tắt') })
    await admin.models.setPersonalPolicy({ allow: true })
  })

  test('chủ tự xoá phải đổi model trước; admin xoá thì bot về chưa có model và chủ được báo', async () => {
    const own = (await bao.models.list()).find((c) => c.scope === 'personal')!
    await expect(bao.models.remove({ credentialId: own.id })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' })
    await expect(ha.models.remove({ credentialId: own.id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    expect(await admin.models.remove({ credentialId: own.id })).toEqual({ ok: true })
    const aris = (await bao.bots.list({}))[0]!
    expect(aris.modelProvider).toBeNull()
    const h = await bao.threads.history({ botId: aris.id })
    expect(JSON.stringify(h.messages.at(-1))).toContain('Admin đã xoá nhà cung cấp B')
  })

  test('overview: fallbackBotCount chỉ đếm bot người xem được thấy, không tính bot đã lưu trữ', async () => {
    const cred = await admin.models.connect({ label: 'Chuỗi', baseUrl: url(), apiKey: 'sk-khoa-cong-ty-2222', models: ['m1', 'm2'], scope: 'org' })
    const chain = [{ credentialId: cred.id, modelId: 'm1' }, { credentialId: cred.id, modelId: 'm2' }]
    const orgId = (await owner.me.get()).org.id
    const sp = await owner.spaces.create({ name: 'Kho chuỗi' })
    for (const [c, role] of [[ha, 'member'], [bao, 'member'], [admin, 'admin']] as const) await api2.deps.systemDb.insert(schema.spaceMember).values({ spaceId: sp.id, userId: (await c.me.get()).user.id, orgId, role })
    const botHa = await ha.bots.create({ spaceId: sp.id, name: 'Bot Hà', mascot: 'lam' }), botBao = await bao.bots.create({ spaceId: sp.id, name: 'Bot Bảo', mascot: 'lam' })
    const gone = await ha.bots.create({ spaceId: sp.id, name: 'Bot cũ', mascot: 'lam' })
    for (const [c, id] of [[ha, botHa.id], [bao, botBao.id], [ha, gone.id]] as const) await c.bots.setModels({ id, chain })
    await ha.bots.remove({ id: gone.id, memory: 'delete' })
    const count = async (c: typeof owner) => (await c.models.overview()).credentials.find((x) => x.id === cred.id)!.models.map((m) => [m.id, m.fallbackBotCount, m.bots.length])
    expect(await count(admin)).toEqual([['m1', 0, 2], ['m2', 2, 0]])
    expect(await count(ha)).toEqual([['m1', 0, 1], ['m2', 1, 0]])
    expect(await count(bao)).toEqual([['m1', 0, 1], ['m2', 1, 0]])
  })

  test('A: bot trong space cá nhân dùng model công ty, admin không thấy bot nhưng thấy số đếm; xoá cần xác nhận, bot về chưa có model và chủ được báo', async () => {
    const comp = await add(admin, 'org', 'Công ty tạm')
    const personal = (await ha.spaces.list()).find((sp) => sp.isPersonal)!
    const aris = (await ha.bots.list({})).find((b) => b.spaceId === personal.id)!
    await ha.bots.update({ id: aris.id, patch: { modelProvider: comp.id, modelId: 'mock-a' } })
    expect((await admin.models.overview()).credentials.find((c) => c.id === comp.id)).toMatchObject({ botCount: 1 })
    await expect(admin.models.remove({ credentialId: comp.id })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED', message: expect.stringContaining('1 bot') })
    expect(await admin.models.remove({ credentialId: comp.id, detach: true })).toEqual({ ok: true })
    expect((await ha.bots.list({})).find((b) => b.id === aris.id)).toMatchObject({ modelProvider: null, modelId: null })
    await expect(ha.threads.send({ botId: aris.id, text: 'chào', clientNonce: 'n-het-model' })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED', message: expect.stringContaining('Bot không còn model nào dùng được') })
    const h = await ha.threads.history({ botId: aris.id })
    expect(JSON.stringify(h.messages.at(-1))).toContain('Công ty tạm')
  })

  test('B: bot đã lưu trữ không chặn xoá nhà cung cấp của chủ', async () => {
    const own = await add(ha, 'personal', 'Riêng tạm B')
    const personal = (await ha.spaces.list()).find((sp) => sp.isPersonal)!
    const bot = await ha.bots.create({ spaceId: personal.id, name: 'Cũ', mascot: 'dev' })
    await ha.bots.update({ id: bot.id, patch: { modelProvider: own.id, modelId: 'mock-a' } })
    await expect(ha.models.remove({ credentialId: own.id })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' })
    await ha.bots.remove({ id: bot.id, memory: 'delete' })
    expect(await ha.models.remove({ credentialId: own.id })).toEqual({ ok: true })
    const [row] = await api2.deps.systemDb.select().from(schema.bot).where(eq(schema.bot.id, bot.id))
    expect(row?.modelProvider).toBeNull()
  })
})

test('overview: tổng tháng vượt 2 tỉ không làm hỏng màn Models', async () => {
  const cred = (await a.models.list()).find((c) => c.label === 'Hai model')!
  const [bot] = await a.bots.list({})
  const me = await a.me.get(); const [sp] = await a.spaces.list()
  const row = { orgId: me.org.id, spaceId: sp.id, botId: bot.id, model: `${cred.id}/mock-b`, inputTokens: 2_000_000_000, outputTokens: 0 }
  await api.deps.systemDb.insert(schema.usageRecord).values([row, row])
  const o = (await a.models.overview()).credentials.find((c) => c.id === cred.id)!
  expect(o.models.find((m) => m.id === 'mock-b')?.tokensThisMonth).toBe(4_000_000_000)
})

test('models.check: gọi runtime lỗi không làm hỏng kết quả kiểm tra', async () => {
  const cred = await a.models.connect({ label: 'Runtime tắt', baseUrl: mock.url, apiKey: 'sk-rt-tat', models: ['mock-a'] })
  const failing = vi.spyOn(api.deps.runtime, 'modelChecked').mockRejectedValueOnce(new Error('runtime tắt'))
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    expect(await a.models.check({ credentialId: cred.id })).toEqual({ ok: true, message: null, tools: { "mock-a": true } })
    expect(failing).toHaveBeenCalledOnce()
    expect(logged).toHaveBeenCalledWith(`modelChecked ${cred.id}:`, 'runtime tắt')
  } finally { failing.mockRestore(); logged.mockRestore() }
})

test('models.check thành công thì báo runtime xoá nghỉ của credential, lỗi thì không', async () => {
  const cred = await a.models.connect({ label: 'Kiểm lại', baseUrl: mock.url, apiKey: 'sk-kiem-lai', models: ['mock-a'] })
  const checked = () => runtimeCalls(api).filter(([k, v]) => k === 'modelChecked' && v.credentialId === cred.id)
  let revoked = true
  mock.script({ when: (r) => revoked && r.auth === 'Bearer sk-kiem-lai', reply: { status: 401 } })
  expect((await a.models.check({ credentialId: cred.id })).ok).toBe(false)
  expect(checked()).toEqual([])
  revoked = false
  expect((await a.models.check({ credentialId: cred.id })).ok).toBe(true)
  expect(checked()).toHaveLength(1)
})
