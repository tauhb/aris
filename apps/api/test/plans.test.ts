import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { startFakeCopilot, startFakeXai, type FakePlanServer } from '@aris/testkit'
import { open, schema } from '@aris/db'
import { probeCredential } from '../src/tool-probe.ts'
import { rpcClient, seedRunner, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi, xai: FakePlanServer, gh: Awaited<ReturnType<typeof startFakeCopilot>>
let admin: ReturnType<typeof rpcClient>, member: ReturnType<typeof rpcClient>

beforeAll(async () => {
  xai = await startFakeXai()
  gh = await startFakeCopilot()
  api = await startTestApi({ env: { ARIS_XAI_AUTH_URL: xai.url, ARIS_XAI_BASE_URL: xai.url, ARIS_COPILOT_SIGNIN: '1', ARIS_GITHUB_URL: gh.url, ARIS_GITHUB_API_URL: gh.url, ARIS_COPILOT_BASE_URL: gh.url } })
  admin = rpcClient(api, await api.signUp('minhanh@anphat.vn', 'Trần Minh Anh'))
  await admin.members.invite({ email: 'ha@anphat.vn', role: 'member' })
  member = rpcClient(api, await api.signUp('ha@anphat.vn', 'Lê Thu Hà'))
})
afterAll(async () => { await api?.close(); await xai?.close(); await gh?.close() })

const connect = async (plan: 'supergrok' | 'copilot', fake: FakePlanServer, who = admin, models: string[] = plan === 'supergrok' ? ['grok-4.5'] : ['gpt-5.6'], scope: 'org' | 'personal' = 'org') => {
  const { loginId } = await who.models.planBegin({ plan })
  fake.approve()
  const polled = await who.models.planPoll({ loginId })
  expect(polled).toMatchObject({ state: 'done', message: null })
  return { polled, row: await who.models.planFinish({ loginId, models, scope }) }
}
const rowOf = async (id: string) => (await api.deps.systemDb.select().from(schema.modelCredential).where(eq(schema.modelCredential.id, id)))[0]!
const chat = (token: string, model: string) => api.request('/llm/v1/chat/completions', {
  method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
  body: JSON.stringify({ model, stream: true, messages: [{ role: 'user', content: 'chào' }] }),
})
const runnerOf = async (who: typeof admin) => {
  const me = await who.me.get(); const sp = (await who.spaces.list()).find((s) => s.isPersonal)!
  return seedRunner(api, { orgId: me.org.id, spaceId: sp.id })
}

describe('danh mục', () => {
  test('overview nói gói nào đang mở', async () => {
    expect((await admin.models.overview()).plans).toEqual(['chatgpt', 'supergrok', 'copilot'])
  })

  test('không đặt biến thì cả ba gói đều tắt; tắt thì không lấy được mã', async () => {
    const off = await startTestApi({ env: { ARIS_CHATGPT_SIGNIN: '', ARIS_SUPERGROK_SIGNIN: '' } })
    try {
      const a = rpcClient(off, await off.signUp('a@anphat.vn', 'Minh Anh'))
      expect((await a.models.overview()).plans).toEqual([])
      for (const plan of ['chatgpt', 'supergrok', 'copilot'] as const) await expect(a.models.planBegin({ plan })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    } finally { await off.close() }
  })
})

describe('SuperGrok', () => {
  test('đăng nhập: mã, chờ, xong thì có model chat, bỏ model ảnh; token mã hoá, không lộ ra ngoài', async () => {
    const { loginId, userCode, verificationUrl } = await admin.models.planBegin({ plan: 'supergrok' })
    expect(userCode).toBe('GROK-1234')
    expect(verificationUrl).toContain('/verify')
    expect(await admin.models.planPoll({ loginId })).toMatchObject({ state: 'pending' })
    xai.approve()
    const done = await admin.models.planPoll({ loginId })
    expect(done).toMatchObject({ state: 'done', planLabel: 'SuperGrok' })
    expect(done.models.map((m) => m.id)).toEqual(['grok-4.5', 'grok-build-0.1'])
    const row = await admin.models.planFinish({ loginId, models: ['grok-4.5'], scope: 'org' })
    expect(row).toMatchObject({ label: 'SuperGrok', authKind: 'supergrok', planOwnerName: 'Trần Minh Anh', scope: 'org' })
    expect(row.baseUrl).toBe(xai.url)
    const db = await rowOf(row.id)
    expect(db.apiKey).not.toContain('rt-')
    expect(JSON.parse(open(api.deps.env.masterKey, db.apiKey, `model_credential:${db.id}`)).accountId).toBe('xai-user-1')
    expect((await member.models.overview()).credentials.find((c) => c.id === row.id)).toMatchObject({ baseUrl: null, authKind: 'supergrok' })
    await admin.models.remove({ credentialId: row.id, detach: true })
  })

  test('từ chối trên trang của hãng thì báo rõ', async () => {
    const fake = await startFakeXai()
    const local = await startTestApi({ env: { ARIS_XAI_AUTH_URL: fake.url, ARIS_XAI_BASE_URL: fake.url } })
    try {
      const a = rpcClient(local, await local.signUp('b@anphat.vn', 'B'))
      const { loginId } = await a.models.planBegin({ plan: 'supergrok' })
      fake.deny()
      expect(await a.models.planPoll({ loginId })).toMatchObject({ state: 'failed', message: expect.stringContaining('từ chối') })
    } finally { await local.close(); await fake.close() }
  })

  test('gateway dùng token gói ở route chat, xưng tên thật, luồng chuyển nguyên', async () => {
    const { row } = await connect('supergrok', xai)
    const res = await chat(await runnerOf(admin), `${row.id}/grok-4.5`)
    expect(res.status).toBe(200)
    expect(await res.text()).toContain('OK: chào')
    // Bài thử công cụ lúc kết nối: gọi đúng tool đúng mã nên dùng được; token chỉ ở header.
    expect((await rowOf(row.id)).toolsOk['grok-4.5']).toMatchObject({ ok: true })
    const probe = xai.requests.find((x) => JSON.stringify(x.body.tools ?? []).includes('aris_probe'))!
    expect(probe.body.tool_choice).toBeUndefined()
    expect(probe.headers.authorization).toMatch(/^Bearer /)
    const r = xai.requests.at(-1)!
    expect(r.body.model).toBe('grok-4.5')
    expect(r.headers['user-agent']).toBe('aris/1.0')
    expect((await rowOf(row.id)).lastCheckOk).toBe(true)
    await admin.models.remove({ credentialId: row.id, detach: true })
  })

  test('token hết hạn: làm mới một lần rồi chạy; refresh hỏng thì báo đăng nhập lại, không lộ token', async () => {
    const { row } = await connect('supergrok', xai)
    const token = await runnerOf(admin)
    xai.expireAccess()
    const before = xai.refreshCalls
    expect((await chat(token, `${row.id}/grok-4.5`)).status).toBe(200)
    expect(xai.refreshCalls).toBe(before + 1)
    xai.expireAccess(); xai.revokeRefresh()
    const res = await chat(token, `${row.id}/grok-4.5`)
    expect(res.status).toBe(401)
    const text = await res.text()
    expect(text).toContain('Gói SuperGrok cần đăng nhập lại')
    expect(text).not.toContain('khoá sai')
    expect((await rowOf(row.id)).lastCheckOk).toBe(false)
    expect((await admin.models.check({ credentialId: row.id })).message).toContain('Gói SuperGrok cần đăng nhập lại')
    await admin.models.remove({ credentialId: row.id, detach: true })
  })
})

describe('GitHub Copilot', () => {
  test('hai lớp token: OAuth đổi lấy token Copilot; chỉ lấy model chat bật trong bộ chọn, gồm cả Gemini', async () => {
    const { loginId, verificationUrl } = await admin.models.planBegin({ plan: 'copilot' })
    expect(verificationUrl).toContain('/login/device')
    expect(await admin.models.planPoll({ loginId })).toMatchObject({ state: 'pending' })
    gh.approve()
    const done = await admin.models.planPoll({ loginId })
    expect(done).toMatchObject({ state: 'done', planLabel: 'GitHub Copilot' })
    expect(done.models).toEqual([{ id: 'gpt-5.6', contextWindow: 200000, image: false }, { id: 'gemini-3.6-flash', contextWindow: 1000000, image: false }])
    const row = await admin.models.planFinish({ loginId, models: ['gemini-3.6-flash'], scope: 'personal' })
    expect(row).toMatchObject({ authKind: 'copilot', scope: 'personal' })
    const t = JSON.parse(open(api.deps.env.masterKey, (await rowOf(row.id)).apiKey, `model_credential:${row.id}`))
    expect(t).toMatchObject({ refresh: 'gho_oauth', accountId: '42' })
    expect(t.access).toContain('proxy-ep')
    await admin.models.remove({ credentialId: row.id })
  })

  test('tài khoản chưa có gói thì báo rõ', async () => {
    const fake = await startFakeCopilot({ subscribed: false })
    const local = await startTestApi({ env: { ARIS_COPILOT_SIGNIN: '1', ARIS_GITHUB_URL: fake.url, ARIS_GITHUB_API_URL: fake.url, ARIS_COPILOT_BASE_URL: fake.url } })
    try {
      const a = rpcClient(local, await local.signUp('c@anphat.vn', 'C'))
      const { loginId } = await a.models.planBegin({ plan: 'copilot' })
      fake.approve()
      expect(await a.models.planPoll({ loginId })).toMatchObject({ state: 'failed', message: 'Tài khoản GitHub này chưa có gói Copilot.' })
    } finally { await local.close(); await fake.close() }
  })

  test('gateway không giả danh VS Code', async () => {
    const { row } = await connect('copilot', gh)
    // Bài thử công cụ của Copilot đi qua chat completions với header của gói, cùng danh tính aris.
    expect((await rowOf(row.id)).toolsOk['gpt-5.6']).toMatchObject({ ok: true })
    const probe = gh.requests.find((x) => JSON.stringify(x.body.tools ?? []).includes('aris_probe'))!
    expect(probe.headers['editor-version']).toBe('aris/1.0')
    // Kiểm lại thì thử lại và đóng dấu giờ mới.
    const at = (await rowOf(row.id)).toolsOk['gpt-5.6'].at
    await new Promise((r) => setTimeout(r, 5))
    expect((await admin.models.check({ credentialId: row.id })).tools).toEqual({ 'gpt-5.6': true })
    expect((await rowOf(row.id)).toolsOk['gpt-5.6'].at).toBeGreaterThan(at)
    expect((await chat(await runnerOf(admin), `${row.id}/gpt-5.6`)).status).toBe(200)
    const r = gh.requests.at(-1)!
    expect(r.headers['copilot-integration-id']).toBeUndefined()
    expect(r.headers['editor-version']).toBe('aris/1.0')
    expect(r.headers['user-agent']).toBe('aris/1.0')
    await admin.models.remove({ credentialId: row.id, detach: true })
  })

  test('token Copilot hết hạn thì đổi lại bằng OAuth; OAuth bị thu hồi thì báo đăng nhập lại', async () => {
    const { row } = await connect('copilot', gh)
    const token = await runnerOf(admin)
    gh.expireAccess()
    expect((await chat(token, `${row.id}/gpt-5.6`)).status).toBe(200)
    gh.expireAccess(); gh.revokeRefresh()
    const res = await chat(token, `${row.id}/gpt-5.6`)
    expect(res.status).toBe(401)
    expect(await res.text()).toContain('Gói GitHub Copilot cần đăng nhập lại')
    await admin.models.remove({ credentialId: row.id, detach: true })
  })
})

describe('bài thử công cụ với gói: 401, token', () => {
  const depsWith = (fetchStub: (url: string, init: RequestInit) => Promise<Response>) =>
    ({ ...api.deps, env: { ...api.deps.env, modelEgress: { ...api.deps.env.modelEgress, fetch: fetchStub as never } } })
  const real = (url: string, init: RequestInit) => fetch(url, { ...init, dispatcher: undefined } as RequestInit)

  test('401 thì làm mới token đúng một lần rồi thử lại; vẫn 401 hay 403 là error, không ghi nhãn', async () => {
    const { row } = await connect('supergrok', xai)
    const cred = await rowOf(row.id)
    for (const status of [401, 403]) {
      let posts = 0
      let refreshes = 0
      // Refresh giả riêng của test này: fake xAI dùng chung đã bị thu hồi refresh ở ca trước.
      const verdict = await probeCredential(depsWith(async (url) => {
        if (url.endsWith('/chat/completions')) { posts += 1; return new Response('{}', { status }) }
        refreshes += 1
        return new Response(JSON.stringify({ access_token: 'moi', refresh_token: 'rt-moi', expires_in: 3600 }), { status: 200, headers: { 'content-type': 'application/json' } })
      }), cred)
      expect(verdict).toEqual({ 'grok-4.5': 'error' })
      if (status === 401) { expect(posts).toBe(2); expect(refreshes).toBe(1) } else { expect(posts).toBe(1); expect(refreshes).toBe(0) }
    }
    await admin.models.remove({ credentialId: row.id, detach: true })
  })

  test('refresh lỗi hay hết giờ là error chứ không phải chỉ trò chuyện', async () => {
    const { row } = await connect('supergrok', xai)
    const cred = await rowOf(row.id)
    const timeout = Object.assign(new Error('hết giờ'), { name: 'TimeoutError' })
    const verdict = await probeCredential(depsWith(async (url, init) => {
      if (url.endsWith('/chat/completions')) return new Response('{}', { status: 401 })
      if (url.includes('/oauth2/token')) throw timeout
      return real(url, init)
    }), cred)
    expect(verdict).toEqual({ 'grok-4.5': 'error' })
    await admin.models.remove({ credentialId: row.id, detach: true })
  })
})
