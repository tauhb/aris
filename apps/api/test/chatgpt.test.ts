import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'
import { startFakeChatgpt, type FakeChatgpt } from '@aris/testkit'
import { open, schema } from '@aris/db'
import { probeCredential } from '../src/tool-probe.ts'
import { chatgptHeaders, chatgptRequest, planUsageOf } from '../src/chatgpt.ts'
import { rpcClient, seedRunner, startTestApi, runtimeCalls, type TestApi } from './helpers.ts'

let api: TestApi, fake: FakeChatgpt, admin: ReturnType<typeof rpcClient>, member: ReturnType<typeof rpcClient>, other: ReturnType<typeof rpcClient>

beforeAll(async () => {
  fake = await startFakeChatgpt()
  api = await startTestApi({ env: { ARIS_CHATGPT_AUTH_URL: fake.authUrl, ARIS_CHATGPT_BASE_URL: fake.baseUrl } })
  const adminCookie = await api.signUp('minhanh@anphat.vn', 'Trần Minh Anh')
  admin = rpcClient(api, adminCookie)
  other = rpcClient(api, await api.signUp('nguoi@khac.vn', 'Người Khác'))
  await admin.members.invite({ email: 'ha@anphat.vn', role: 'member' })
  member = rpcClient(api, await api.signUp('ha@anphat.vn', 'Lê Thu Hà'))
})
afterAll(async () => { await api?.close(); await fake?.close() })

const connect = async (who = admin, scope: 'org' | 'personal' = 'org', models = ['gpt-6.1-sol', 'gpt-6-luna']) => {
  const { loginId } = await who.models.planBegin({ plan: 'chatgpt' })
  fake.approve()
  const polled = await who.models.planPoll({ loginId })
  expect(polled).toMatchObject({ state: 'done', message: null })
  return who.models.planFinish({ loginId, models, scope })
}
const rowOf = async (id: string) => (await api.deps.systemDb.select().from(schema.modelCredential).where(eq(schema.modelCredential.id, id)))[0]
const remove = async (who: typeof admin, id: string) => who.models.remove({ credentialId: id, detach: true })
const responses = (token: string, model: string, input: unknown = [{ role: 'user', content: [{ type: 'input_text', text: 'chào' }] }], extra: Record<string, unknown> = {}) => api.request('/llm/v1/responses', {
  method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
  body: JSON.stringify({ model, stream: true, store: false, input, ...extra }),
})
const runnerOf = async (who: typeof admin) => {
  const me = await who.me.get(); const sp = (await who.spaces.list()).find((s) => s.isPersonal)!
  return { token: await seedRunner(api, { orgId: me.org.id, spaceId: sp.id }), spaceId: sp.id, orgId: me.org.id }
}

describe('dựng request', () => {
  test('bỏ tham số backend từ chối, thêm chuỗi suy luận, giữ tool và lịch sử', () => {
    const tools = [{ type: 'function', name: 'get_time' }]
    const out = chatgptRequest({ model: 'c1/gpt-6-luna', temperature: 0.5, top_p: 1, metadata: { a: 1 }, user: 'x', service_tier: 'auto', safety_identifier: 'y', max_output_tokens: 64, tools, input: [{ role: 'user', content: 'hi' }], store: true }, 'gpt-6-luna')
    expect(out).toEqual({ model: 'gpt-6-luna', tools, input: [{ role: 'user', content: 'hi' }], store: false, stream: true, include: ['reasoning.encrypted_content'] })
  })

  test('lời nhắc hệ thống đầu tiên lên instructions; mảng hay chuỗi đều được', () => {
    expect(chatgptRequest({ input: [{ role: 'system', content: 'Trả lời ngắn' }, { role: 'user', content: 'hi' }] }, 'm')).toMatchObject({ instructions: 'Trả lời ngắn', input: [{ role: 'user', content: 'hi' }] })
    expect(chatgptRequest({ input: [{ role: 'developer', content: [{ type: 'input_text', text: 'A' }, { type: 'input_text', text: 'B' }] }, { role: 'user', content: 'hi' }] }, 'm')).toMatchObject({ instructions: 'A\nB' })
  })

  test('lời nhắc giữa hội thoại giữ nguyên chỗ', () => {
    const later = { role: 'developer', content: 'giữa chừng' }
    expect(chatgptRequest({ input: [{ role: 'user', content: 'hi' }, later] }, 'm')).toMatchObject({ input: [{ role: 'user', content: 'hi' }, later] })
  })

  test('tự xưng là aris, không giả ứng dụng khác', () => {
    const h = chatgptHeaders({ access: 'tok', refresh: 'r', expires: 0, accountId: 'acct' })
    expect(h).toMatchObject({ authorization: 'Bearer tok', 'chatgpt-account-id': 'acct', originator: 'aris', 'OpenAI-Beta': 'responses=experimental' })
    expect(h['User-Agent']).toMatch(/^aris\//)
  })

  test('đọc hạn mức từ header; thiếu header thì không có', () => {
    const h = new Headers({ 'x-codex-primary-used-percent': '2', 'x-codex-primary-window-minutes': '300', 'x-codex-primary-reset-at': '1793856898', 'x-codex-secondary-used-percent': '87', 'x-codex-secondary-window-minutes': '10080', 'x-codex-secondary-reset-at': '1793976173' })
    expect(planUsageOf(h)).toEqual({ shortPercent: 2, shortResetAt: 1793856898, weekPercent: 87, weekResetAt: 1793976173 })
    expect(planUsageOf(new Headers())).toBeNull()
  })
})

describe('đăng nhập', () => {
  test('đủ luồng: lấy mã, chờ, chọn model; không kết quả nào chứa token', async () => {
    const begun = await admin.models.planBegin({ plan: 'chatgpt' })
    expect(begun).toMatchObject({ userCode: 'AB12-CD345', verificationUrl: `${fake.authUrl}/codex/device`, expiresInSeconds: 900 })
    const polled = await admin.models.planPoll({ loginId: begun.loginId })
    fake.approve()
    expect(['pending', 'done']).toContain(polled.state)
    const done = await admin.models.planPoll({ loginId: begun.loginId })
    expect(done).toMatchObject({ state: 'done', planLabel: 'ChatGPT Plus' })
    expect(done.models).toEqual([{ id: 'gpt-6.1-sol', contextWindow: 500000, image: true }, { id: 'gpt-6-luna', contextWindow: 272000, image: true }, { id: 'gpt-chu', contextWindow: 100000, image: false }])
    const cred = await admin.models.planFinish({ loginId: begun.loginId, models: ['gpt-6.1-sol', 'gpt-chu'], scope: 'org' })
    expect(cred).toMatchObject({ label: 'ChatGPT Plus', scope: 'org', models: ['gpt-6.1-sol', 'gpt-chu'], authKind: 'chatgpt', planOwnerName: 'Trần Minh Anh' })
    const all = JSON.stringify([begun, polled, done, cred, await admin.models.list(), await admin.models.overview()])
    expect(all).not.toMatch(/rt-\d|eyJ/)
    const row = await rowOf(cred.id)
    expect(row.authKind).toBe('chatgpt')
    expect(row.apiKey).not.toContain('rt-')
    expect(JSON.parse(open(api.deps.env.masterKey, row.apiKey, `model_credential:${row.id}`))).toMatchObject({ accountId: 'acct-1' })
    expect(row.visionModels).toEqual(['gpt-6.1-sol'])
    expect(row.contextWindows).toEqual({ 'gpt-6.1-sol': 500000, 'gpt-chu': 100000 })
    // Bài thử công cụ qua Responses: gpt-chu chỉ trả chữ nên là chỉ trò chuyện; token đi ở header, không ở thân.
    expect(Object.fromEntries(Object.entries(row.toolsOk).map(([m, r]) => [m, r.ok]))).toEqual({ 'gpt-6.1-sol': true, 'gpt-chu': false })
    const probe = fake.requests.find((r) => JSON.stringify(r.body.tools ?? []).includes('aris_probe'))!
    expect(probe.body.tool_choice).toBeUndefined()
    expect(JSON.stringify(probe.body)).not.toContain(probe.auth!.replace('Bearer ', ''))
    expect(row.keyHint).toBe('')
    expect(runtimeCalls(api).some(([k]) => k === 'modelsChanged')).toBe(true)
    await remove(admin, cred.id)
  })

  test('thành viên không thêm được cho cả công ty; thêm cho riêng mình thì được', async () => {
    const { loginId } = await member.models.planBegin({ plan: 'chatgpt' })
    fake.approve()
    await member.models.planPoll({ loginId })
    await expect(member.models.planFinish({ loginId, models: ['gpt-6-luna'], scope: 'org' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    const cred = await member.models.planFinish({ loginId, models: ['gpt-6-luna'], scope: 'personal' })
    expect(cred).toMatchObject({ scope: 'personal', spaceId: expect.any(String) })
    await remove(member, cred.id)
  })

  test('người khác không xem hay hoàn tất được phiên', async () => {
    const { loginId } = await admin.models.planBegin({ plan: 'chatgpt' })
    await expect(other.models.planPoll({ loginId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(member.models.planFinish({ loginId, models: ['gpt-6-luna'], scope: 'personal' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await admin.models.planCancel({ loginId })
    await expect(admin.models.planPoll({ loginId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })

  test('lấy mã mới thì huỷ phiên cũ', async () => {
    const first = await admin.models.planBegin({ plan: 'chatgpt' })
    await admin.models.planBegin({ plan: 'chatgpt' })
    await expect(admin.models.planPoll({ loginId: first.loginId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })

  test('chỉ chọn được model có trong danh sách của tài khoản', async () => {
    const { loginId } = await admin.models.planBegin({ plan: 'chatgpt' })
    fake.approve()
    await admin.models.planPoll({ loginId })
    await expect(admin.models.planFinish({ loginId, models: ['gpt-reserve'], scope: 'org' })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  })

  test('đăng nhập lại cùng tài khoản cập nhật thẻ cũ, không tạo thẻ thứ hai', async () => {
    const first = await connect()
    const before = (await rowOf(first.id)).apiKey
    const { loginId } = await admin.models.planBegin({ plan: 'chatgpt' })
    fake.approve()
    const polled = await admin.models.planPoll({ loginId })
    expect(polled).toMatchObject({ existing: { id: first.id, models: first.models, scope: 'org' } })
    const atBefore = (await rowOf(first.id)).toolsOk
    await new Promise((r) => setTimeout(r, 5))
    const again = await admin.models.planFinish({ loginId, models: first.models, scope: 'org' })
    expect(again.id).toBe(first.id)
    expect((await rowOf(first.id)).apiKey).not.toBe(before)
    // Đăng nhập lại cùng model: kết quả cũ bị xoá và thử lại, nên giờ thử mới hơn.
    const atAfter = (await rowOf(first.id)).toolsOk
    for (const m of first.models) expect(atAfter[m].at).toBeGreaterThan(atBefore[m].at)
    // Đăng nhập lại thì hết nghỉ: runtime xoá dòng model_rest của credential.
    expect(runtimeCalls(api).filter(([k, v]) => k === 'modelChecked' && v.credentialId === first.id).length).toBeGreaterThanOrEqual(2)
    expect((await admin.models.list()).filter((c) => c.authKind === 'chatgpt')).toHaveLength(1)
    await remove(admin, first.id)
  })

  test('công ty tắt nhà cung cấp riêng thì không thêm được cho riêng mình, vẫn thêm được cho công ty', async () => {
    await admin.models.setPersonalPolicy({ allow: false })
    try {
      const { loginId } = await admin.models.planBegin({ plan: 'chatgpt' })
      fake.approve()
      await admin.models.planPoll({ loginId })
      await expect(admin.models.planFinish({ loginId, models: ['gpt-6-luna'], scope: 'personal' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
      const cred = await admin.models.planFinish({ loginId, models: ['gpt-6-luna'], scope: 'org' })
      await remove(admin, cred.id)
    } finally { await admin.models.setPersonalPolicy({ allow: true }) }
  })

  test('nhãn gói hiện cho thành viên trong danh sách và màn Models', async () => {
    const cred = await connect()
    const seen = (await member.models.list()).find((c) => c.id === cred.id)
    expect(seen).toMatchObject({ planOwnerName: 'Trần Minh Anh', baseUrl: null })
    const card = (await member.models.overview()).credentials.find((c) => c.id === cred.id)
    expect(card).toMatchObject({ authKind: 'chatgpt', planOwnerName: 'Trần Minh Anh', canManage: false })
    await remove(admin, cred.id)
  })
})

describe('gateway', () => {
  let credId: string, token: string
  beforeEach(async () => {
    credId = (await connect()).id
    token = (await runnerOf(member)).token
    fake.requests.length = 0
  })
  const finish = () => remove(admin, credId)

  test('gói công ty chạy được từ space khác, đúng địa chỉ và header, token không về runner, ghi hạn mức', async () => {
    const res = await responses(token, `${credId}/gpt-6-luna`, [{ role: 'system', content: 'Ngắn' }, { role: 'user', content: 'chào' }], { temperature: 0.5 })
    expect(res.status).toBe(200)
    const text = await res.text()
    expect(text).toContain('OK: chào')
    expect(text).not.toMatch(/rt-\d/)
    const r = fake.requests.at(-1)!
    expect(r).toMatchObject({ accountId: 'acct-1', originator: 'aris' })
    expect(r.auth).toMatch(/^Bearer ey/)
    expect(r.body).toMatchObject({ model: 'gpt-6-luna', instructions: 'Ngắn', store: false, stream: true })
    expect(r.body.temperature).toBeUndefined()
    expect((await rowOf(credId)).planUsage).toEqual({ shortPercent: 2, shortResetAt: 1793856898, weekPercent: 12, weekResetAt: 1793976173 })
    await finish()
  })

  test('access token bị từ chối thì làm mới đúng một lần rồi gọi lại, lưu token mới', async () => {
    const before = (await rowOf(credId)).apiKey
    const calls = fake.refreshCalls
    fake.expireAccess()
    const res = await responses(token, `${credId}/gpt-6-luna`)
    expect(res.status).toBe(200)
    expect(fake.refreshCalls).toBe(calls + 1)
    expect((await rowOf(credId)).apiKey).not.toBe(before)
    await finish()
  })

  test('hai lời gọi cùng lúc chỉ làm mới một lần', async () => {
    const calls = fake.refreshCalls
    fake.expireAccess()
    const [a, b] = await Promise.all([responses(token, `${credId}/gpt-6-luna`), responses(token, `${credId}/gpt-6-luna`)])
    expect([a.status, b.status]).toEqual([200, 200])
    expect(fake.refreshCalls).toBe(calls + 1)
    await finish()
  })

  test('refresh token bị thu hồi: báo đăng nhập lại, đánh dấu thẻ, không lộ token', async () => {
    fake.expireAccess(); fake.revokeRefresh()
    const res = await responses(token, `${credId}/gpt-6-luna`)
    expect(res.status).toBe(401)
    const body = await res.text()
    expect(body).toContain('đăng nhập lại')
    expect(body).not.toContain('token sai')
    expect((await rowOf(credId)).lastCheckOk).toBe(false)
  })

  test('hết hạn mức: chuyển lỗi nguyên văn để lớp chuỗi đọc giờ reset', async () => {
    await api.deps.systemDb.update(schema.modelCredential).set({ lastCheckOk: true }).where(eq(schema.modelCredential.id, credId))
    fake.failNext(429, 'The usage limit has been reached, try again in 2h')
    const res = await responses(token, `${credId}/gpt-6-luna`)
    expect(res.status).toBe(429)
    expect(await res.text()).toContain('try again in 2h')
    expect((await rowOf(credId)).lastCheckOk).toBe(true)
    await finish()
  })

  test('mức dùng chạm 100%: báo runtime cho credential nghỉ tới giờ reset muộn nhất; 95% thì không', async () => {
    const rests = () => runtimeCalls(api).filter(([k, v]) => k === 'modelRest' && v.credentialId === credId)
    const me = await admin.me.get()
    const now = Math.floor(Date.now() / 1000)
    fake.usageHeaders = { 'x-codex-primary-used-percent': '95', 'x-codex-primary-reset-at': String(now + 3600), 'x-codex-secondary-used-percent': '40' }
    expect((await responses(token, `${credId}/gpt-6-luna`)).status).toBe(200)
    expect(rests()).toEqual([])
    fake.usageHeaders = { 'x-codex-primary-used-percent': '100', 'x-codex-primary-reset-at': String(now + 2 * 3600), 'x-codex-secondary-used-percent': '100', 'x-codex-secondary-reset-at': String(now + 3 * 3600) }
    expect((await responses(token, `${credId}/gpt-6-luna`)).status).toBe(200)
    expect(rests()).toEqual([['modelRest', { orgId: me.org.id, credentialId: credId, until: (now + 3 * 3600) * 1000 }]])
    // Giờ reset lạ (đã qua) thì bỏ.
    fake.usageHeaders = { 'x-codex-primary-used-percent': '100', 'x-codex-primary-reset-at': String(now - 60) }
    expect((await responses(token, `${credId}/gpt-6-luna`)).status).toBe(200)
    expect(rests()).toHaveLength(1)
    fake.usageHeaders = {}
    await finish()
  })

  test('gói cá nhân: runner space khác nhận 404, công ty tắt nhận 403', async () => {
    const mine = await connect(member, 'personal', ['gpt-6-luna'])
    const adminRunner = await runnerOf(admin)
    expect((await responses(adminRunner.token, `${mine.id}/gpt-6-luna`)).status).toBe(404)
    await admin.models.setPersonalPolicy({ allow: false })
    try { expect((await responses(token, `${mine.id}/gpt-6-luna`)).status).toBe(403) } finally { await admin.models.setPersonalPolicy({ allow: true }) }
    await remove(member, mine.id)
    await finish()
  })

  test('model không chọn hoặc nhà cung cấp thường nhận 404; không gọi lên hãng', async () => {
    expect((await responses(token, `${credId}/gpt-chu`)).status).toBe(404)
    expect(fake.requests).toHaveLength(0)
    await finish()
  })

  test('gói không đi qua route chat, để token không bị gửi nhầm', async () => {
    const res = await api.request('/llm/v1/chat/completions', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ model: `${credId}/gpt-6-luna`, messages: [] }) })
    expect(res.status).toBe(404)
    await finish()
  })

  test('models.check với gói: kiểm bằng danh sách model, chỉ gửi bài thử công cụ, không gửi tin', async () => {
    expect(await admin.models.check({ credentialId: credId })).toEqual({ ok: true, message: null, tools: { 'gpt-6-luna': true, 'gpt-6.1-sol': true } })
    expect(fake.requests.length).toBeGreaterThan(0)
    expect(fake.requests.every((r) => JSON.stringify(r.body.tools ?? []).includes('aris_probe'))).toBe(true)
    await finish()
  })
})

describe('gói đang tắt', () => {
  test('không bật ARIS_CHATGPT_SIGNIN: đăng nhập 403, gateway 409, màn Models biết để ẩn, dữ liệu giữ nguyên', async () => {
    const cred = await connect()
    const { token } = await runnerOf(admin)
    api.deps.env.chatgptSignin = false
    try {
      await expect(admin.models.planBegin({ plan: 'chatgpt' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
      expect((await responses(token, `${cred.id}/gpt-6-luna`)).status).toBe(409)
      expect((await admin.models.overview()).plans).not.toContain('chatgpt')
      expect(await rowOf(cred.id)).toBeTruthy()
    } finally { api.deps.env.chatgptSignin = true }
    await remove(admin, cred.id)
  })
})

describe('bài thử công cụ qua Responses: lỗi trong luồng 200 không gắn nhãn', () => {
  const sse = (events: unknown[]) => new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(''), { status: 200, headers: { 'content-type': 'text/event-stream' } })
  const verdictOf = async (events: unknown[]) => {
    const cred = await connect(admin, 'org', ['gpt-6-luna'])
    try {
      const row = await rowOf(cred.id)
      const deps = { ...api.deps, env: { ...api.deps.env, modelEgress: { ...api.deps.env.modelEgress, fetch: (async () => sse(events)) as never } } }
      return (await probeCredential(deps, row))['gpt-6-luna']
    } finally { await remove(admin, cred.id) }
  }
  test('response.failed, error hay luồng hết mà chưa completed là error; completed không gọi tool là chat', async () => {
    expect(await verdictOf([{ type: 'response.failed', response: { status: 'failed' } }])).toBe('error')
    expect(await verdictOf([{ type: 'error', message: 'x' }])).toBe('error')
    expect(await verdictOf([{ type: 'response.output_text.delta', delta: 'dở' }])).toBe('error')
    expect(await verdictOf([{ type: 'response.output_text.delta', delta: 'chữ' }, { type: 'response.completed', response: { status: 'completed' } }])).toBe('chat')
  })
})

describe('NC21b: giới hạn lượt model trên /v1/responses', () => {
  test('trần 1: lời gọi đầu qua, lời gọi sau 400 TURN_LIMIT và không tới ChatGPT giả', async () => {
    const credId = (await connect()).id
    const r = await runnerOf(member)
    fake.requests.length = 0
    const db = api.deps.systemDb
    const [bot] = await db.select({ id: schema.bot.id }).from(schema.bot).where(eq(schema.bot.spaceId, r.spaceId))
    const [th] = await db.select({ id: schema.thread.id }).from(schema.thread).where(eq(schema.thread.botId, bot!.id))
    const runId = crypto.randomUUID()
    await db.insert(schema.run).values({ id: runId, orgId: r.orgId, spaceId: r.spaceId, botId: bot!.id, threadId: th!.id, status: 'running', userId: (await member.me.get()).user.id, maxModelCalls: 1 })
    const go = () => api.request('/llm/v1/responses', {
      method: 'POST', headers: { authorization: `Bearer ${r.token}`, 'content-type': 'application/json', 'x-aris-run-id': runId },
      body: JSON.stringify({ model: `${credId}/gpt-6-luna`, stream: true, store: false, input: [{ role: 'user', content: [{ type: 'input_text', text: 'chào' }] }] }),
    })
    expect((await go()).status).toBe(200)
    const sent = fake.requests.length
    const blocked = await go()
    expect(blocked.status).toBe(400)
    const j = await blocked.json() as { error: { code: string; message: string } }
    expect(j.error.code).toBe('TURN_LIMIT')
    expect(j.error.message).toContain('ARIS_TURN_LIMIT')
    expect(fake.requests.length).toBe(sent)
    expect((await db.select({ n: schema.run.modelCalls }).from(schema.run).where(eq(schema.run.id, runId)))[0]!.n).toBe(1)
    await remove(admin, credId)
  })
})
