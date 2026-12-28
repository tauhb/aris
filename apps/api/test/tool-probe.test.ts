import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { freshTools, schema } from '@aris/db'
import { startMockGateway, type MockGateway } from '@aris/testkit'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { modelEgressFromEnv } from '@aris/contracts/model-egress'
import { PROBE_LOCK, probeConfig, probeCredential, refreshStaleProbes, runProbeRound, saveProbe } from '../src/tool-probe.ts'
import { rpcClient, runtimeCalls, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi, mock: MockGateway, owner: ReturnType<typeof rpcClient>
beforeAll(async () => {
  mock = await startMockGateway(); api = await startTestApi()
  owner = rpcClient(api, await api.signUp('sep@anphat.vn', 'Sếp'))
})
afterAll(async () => { await api?.close(); await mock?.close() })

const rowOf = async (id: string) => (await api.deps.systemDb.select().from(schema.modelCredential).where(eq(schema.modelCredential.id, id)))[0]!
const toolsOf = async (id: string) => (await rowOf(id)).toolsOk
const codeOf = (r: { lastUserText: string }) => /\d{6}/.exec(r.lastUserText)?.[0]

test('connect: đúng mã là dùng được công cụ; sai mã, tool khác, chữ, 400 không hỗ trợ là chỉ trò chuyện; lỗi 500 không ghi', async () => {
  mock.script({ when: (r) => r.model === 'boom', reply: { status: 500 } })
  const cred = await owner.models.connect({ label: 'Thử', baseUrl: mock.url, apiKey: 'sk-x', models: ['mock-a', 'wrong-code-x', 'other-tool-x', 'text-only', 'no-tools-x', 'boom'] })
  const t = await toolsOf(cred.id)
  expect(Object.fromEntries(Object.entries(t).map(([m, r]) => [m, r.ok]))).toEqual({ 'mock-a': true, 'wrong-code-x': false, 'other-tool-x': false, 'text-only': false, 'no-tools-x': false })
  expect(t['mock-a'].at).toBeGreaterThan(Date.now() - 60_000)
  // Không đặt tool_choice; bài thử có mã 6 số trong lời nhắn.
  const probe = mock.requests.find((r) => r.model === 'mock-a' && r.toolNames.includes('aris_probe'))!
  expect(probe.body.tool_choice).toBeUndefined()
  expect(codeOf(probe)).toMatch(/^\d{6}$/)
})

test('trượt lần đầu thì thử lại một lần với mã mới', async () => {
  const cred = await owner.models.connect({ label: 'Chập chờn', baseUrl: mock.url, apiKey: 'sk-f', models: ['flaky-x'] })
  expect((await toolsOf(cred.id))['flaky-x'].ok).toBe(true)
  const codes = mock.requests.filter((r) => r.model === 'flaky-x' && r.toolNames.includes('aris_probe')).map(codeOf)
  expect(codes).toHaveLength(2)
  expect(codes[0]).not.toBe(codes[1])
})

test('quá hạn giờ là trượt; 400 không nói về công cụ là lỗi, không ghi', async () => {
  const keep = probeConfig.timeoutMs
  probeConfig.timeoutMs = 300
  try {
    mock.script({ when: (r) => r.model === 'bad400' && r.toolNames.length > 0, reply: { status: 400 } })
    const cred = await owner.models.connect({ label: 'Chậm', baseUrl: mock.url, apiKey: 'sk-s', models: ['mock-a', 'slow-x', 'bad400'] })
    expect(Object.fromEntries(Object.entries(await toolsOf(cred.id)).map(([m, r]) => [m, r.ok]))).toEqual({ 'mock-a': true, 'slow-x': false })
  } finally { probeConfig.timeoutMs = keep }
})

test('kết quả quá 7 ngày coi như chưa thử ở models.list và overview', async () => {
  const cred = await owner.models.connect({ label: 'Cũ', baseUrl: mock.url, apiKey: 'sk-o', models: ['text-only'] })
  expect((await owner.models.list()).find((c) => c.id === cred.id)?.noTools).toEqual(['text-only'])
  await api.deps.systemDb.update(schema.modelCredential).set({ toolsOk: { 'text-only': { ok: false, at: Date.now() - 8 * 86400_000 } } }).where(eq(schema.modelCredential.id, cred.id))
  expect((await owner.models.list()).find((c) => c.id === cred.id)?.noTools).toEqual([])
  expect((await owner.models.overview()).credentials.find((c) => c.id === cred.id)?.models[0].tools).toBeNull()
})

test('saveProbe không để bài thử bắt đầu sớm hơn đè kết quả mới', async () => {
  const cred = await owner.models.connect({ label: 'Đua', baseUrl: mock.url, apiKey: 'sk-r', models: ['mock-a'] })
  const at = (await toolsOf(cred.id))['mock-a'].at
  await saveProbe(api.deps.systemDb, cred.id, { 'mock-a': 'chat' }, at - 1000)
  expect((await toolsOf(cred.id))['mock-a']).toEqual({ ok: true, at })
  // Lỗi kết nối không ghi, kể cả khi muộn hơn.
  await saveProbe(api.deps.systemDb, cred.id, { 'mock-a': 'error' }, at + 1000)
  expect((await toolsOf(cred.id))['mock-a']).toEqual({ ok: true, at })
  expect(await saveProbe(api.deps.systemDb, cred.id, { 'mock-a': 'chat' }, at + 2000)).toEqual({ 'mock-a': false })
})

test('model chỉ trò chuyện vẫn đặt được làm model đầu', async () => {
  const cred = await owner.models.connect({ label: 'Chat', baseUrl: mock.url, apiKey: 'sk-c', models: ['text-only'] })
  const [sp] = await owner.spaces.list()
  const bot = await owner.bots.create({ spaceId: sp.id, name: 'Bot chat', mascot: 'lam' })
  await owner.bots.setModels({ id: bot.id, chain: [{ credentialId: cred.id, modelId: 'text-only' }] })
  await owner.bots.update({ id: bot.id, patch: { modelProvider: cred.id, modelId: 'text-only' } })
})

test('refreshStaleProbes chỉ thử model trong chuỗi của bot, kết quả hết hạn hoặc chưa có', async () => {
  const cred = await owner.models.connect({ label: 'Nền', baseUrl: mock.url, apiKey: 'sk-n', models: ['mock-a', 'text-only'] })
  const [sp] = await owner.spaces.list()
  const bot = await owner.bots.create({ spaceId: sp.id, name: 'Bot nền', mascot: 'lam' })
  await owner.bots.setModels({ id: bot.id, chain: [{ credentialId: cred.id, modelId: 'mock-a' }] })
  await api.deps.systemDb.update(schema.modelCredential).set({ toolsOk: {} }).where(eq(schema.modelCredential.id, cred.id))
  const before = mock.requests.length
  await refreshStaleProbes(api.deps)
  const asked = mock.requests.slice(before).filter((r) => r.toolNames.includes('aris_probe')).map((r) => r.model)
  expect(asked).toContain('mock-a')
  expect(asked).not.toContain('text-only')
  expect((await toolsOf(cred.id))['mock-a'].ok).toBe(true)
  // Kết quả còn hạn thì không thử lại.
  const again = mock.requests.length
  await refreshStaleProbes(api.deps)
  expect(mock.requests.slice(again).filter((r) => r.model === 'mock-a' && r.toolNames.includes('aris_probe'))).toHaveLength(0)
  expect(freshTools(await toolsOf(cred.id))).toEqual({ 'mock-a': true })
})

const stubDeps = (handler: (url: string, init: RequestInit) => Response | Promise<Response>) =>
  ({ ...api.deps, env: { ...api.deps.env, modelEgress: { ...api.deps.env.modelEgress, fetch: (async (u: string, i: RequestInit) => handler(u, i)) as never } } })
const codeIn = (init: RequestInit) => /\d{6}/.exec(String(init.body))?.[0] ?? ''
const completion = (message: unknown, finish = 'stop') => new Response(JSON.stringify({ choices: [{ index: 0, message, finish_reason: finish }] }), { status: 200, headers: { 'content-type': 'application/json' } })
const call = (name: string, args: unknown) => ({ role: 'assistant', content: null, tool_calls: [{ id: 'c', type: 'function', function: { name, arguments: args } }] })

test('C1: thân 400 dài 1 MB toàn dấu cách xử lý nhanh, không ReDoS; thân text/plain vẫn nhận ra không hỗ trợ tool', async () => {
  const cred = await owner.models.connect({ label: 'Redos', baseUrl: mock.url, apiKey: 'sk-d', models: ['mock-a'] })
  const row = await rowOf(cred.id)
  const t0 = Date.now()
  const slow = await probeCredential(stubDeps(() => new Response(`tool${' '.repeat(1_000_000)}x`, { status: 400 })), row)
  expect(Date.now() - t0).toBeLessThan(200)
  expect(slow).toEqual({ 'mock-a': 'error' })
  const plain = await probeCredential(stubDeps(() => new Response('This model does not support tools', { status: 400, headers: { 'content-type': 'text/plain' } })), row)
  expect(plain).toEqual({ 'mock-a': 'chat' })
})

test('I2/M7/M8: lỗi trong phản hồi 200 là error; nhiều tool_calls và arguments dạng object được nhận', async () => {
  const row = await rowOf((await owner.models.connect({ label: 'Hình dạng', baseUrl: mock.url, apiKey: 'sk-h', models: ['mock-a'] })).id)
  const verdict = async (h: (init: RequestInit) => Response) => (await probeCredential(stubDeps((_u, i) => h(i)), row))['mock-a']
  expect(await verdict(() => new Response(JSON.stringify({ error: { message: 'quota' } }), { status: 200 }))).toBe('error')
  expect(await verdict(() => new Response(JSON.stringify({ choices: [] }), { status: 200 }))).toBe('error')
  expect(await verdict(() => completion({ role: 'assistant', content: 'dở' }, 'length'))).toBe('error')
  expect(await verdict(() => completion({ role: 'assistant', content: 'xong' }))).toBe('chat')
  expect(await verdict((i) => completion(call('aris_probe', { code: codeIn(i) })))).toBe('ok')
  expect(await verdict((i) => completion({ role: 'assistant', content: null, tool_calls: [
    { id: 'a', type: 'function', function: { name: 'web_search', arguments: '{}' } },
    { id: 'b', type: 'function', function: { name: 'aris_probe', arguments: JSON.stringify({ code: ` ${codeIn(i)} ` }) } },
  ] }))).toBe('ok')
})

test('egress bị chặn là lỗi kết nối, không ghi nhãn', async () => {
  const row = await rowOf((await owner.models.connect({ label: 'Chặn', baseUrl: mock.url, apiKey: 'sk-e', models: ['mock-a'] })).id)
  const strict = { ...api.deps, env: { ...api.deps.env, modelEgress: modelEgressFromEnv({}) } }
  expect(await probeCredential(strict, row)).toEqual({ 'mock-a': 'error' })
})

test('không quá 4 bài thử chạy song song', async () => {
  let live = 0, peak = 0
  const server = createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', async () => {
      if (req.method === 'GET') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ data: [] })) }
      const body = JSON.parse(raw || '{}')
      if (!body.tools) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }] })) }
      live += 1; peak = Math.max(peak, live)
      await new Promise((r) => setTimeout(r, 60))
      live -= 1
      const code = /\d{6}/.exec(body.messages[0].content)?.[0]
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ choices: [{ message: call('aris_probe', JSON.stringify({ code })), finish_reason: 'tool_calls' }] }))
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const models = Array.from({ length: 10 }, (_, i) => `m${i}`)
    const cred = await owner.models.connect({ label: 'Song song', baseUrl: url, apiKey: 'sk-p', models })
    expect(Object.values(await toolsOf(cred.id)).filter((r) => r.ok)).toHaveLength(10)
    expect(peak).toBeGreaterThan(1)
    expect(peak).toBeLessThanOrEqual(4)
  } finally { server.closeAllConnections(); server.close() }
})

test('gói đang tắt: mọi model là error', async () => {
  const row = { ...(await rowOf((await owner.models.connect({ label: 'Gói tắt', baseUrl: mock.url, apiKey: 'sk-t', models: ['mock-a'] })).id)), authKind: 'supergrok' }
  const off = { ...api.deps, env: { ...api.deps.env, supergrokSignin: false } }
  expect(await probeCredential(off, row)).toEqual({ 'mock-a': 'error' })
})

test('việc nền bỏ qua credential lỗi kiểm, nhà cung cấp riêng bị công ty tắt', async () => {
  const [sp] = await owner.spaces.list()
  const bot = await owner.bots.create({ spaceId: sp.id, name: 'Bot lọc', mascot: 'lam' })
  const bad = await owner.models.connect({ label: 'Hỏng', baseUrl: mock.url, apiKey: 'sk-b1', models: ['mock-a'] })
  const mine = await owner.models.connect({ label: 'Riêng', baseUrl: mock.url, apiKey: 'sk-b2', models: ['mock-b'], scope: 'personal' })
  await owner.bots.setModels({ id: bot.id, chain: [{ credentialId: bad.id, modelId: 'mock-a' }, { credentialId: mine.id, modelId: 'mock-b' }] })
  const orgId = (await rowOf(bad.id)).orgId
  const reset = () => api.deps.systemDb.update(schema.modelCredential).set({ toolsOk: {} }).where(eq(schema.modelCredential.orgId, orgId))
  const asked = async () => { const n = mock.requests.length; await refreshStaleProbes(api.deps); const r = mock.requests.slice(n).filter((r) => r.toolNames.includes('aris_probe') && /sk-b[12]$/.test(r.auth ?? '')).map((r) => r.model); return [...new Set(r)] }
  await reset()
  await api.deps.systemDb.update(schema.modelCredential).set({ lastCheckOk: false }).where(eq(schema.modelCredential.id, bad.id))
  expect(await asked()).toEqual(['mock-b'])
  await api.deps.systemDb.update(schema.modelCredential).set({ lastCheckOk: true }).where(eq(schema.modelCredential.id, bad.id))
  await reset()
  await owner.models.setPersonalPolicy({ allow: false })
  try { expect(await asked()).toEqual(['mock-a']) } finally { await owner.models.setPersonalPolicy({ allow: true }) }
})

test('vòng nền: đang giữ khoá advisory thì bỏ qua; không chạy chồng', async () => {
  let release!: () => void
  const held = new Promise<void>((r) => { release = r })
  let locked!: () => void
  const gotLock = new Promise<void>((r) => { locked = r })
  const holder = api.deps.systemDb.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${PROBE_LOCK}))`)
    locked(); await held
  })
  await gotLock
  try { expect(await runProbeRound(api.deps)).toBe(false) } finally { release(); await holder }
  const [a, b] = await Promise.all([runProbeRound(api.deps), runProbeRound(api.deps)])
  expect([a, b].filter(Boolean)).toHaveLength(1)
})

test('Kiểm đổi kết quả thử thì báo runtime cập nhật chuỗi của bot dùng credential đó; không đổi thì không báo', async () => {
  const cred = await owner.models.connect({ label: 'Báo chuỗi', baseUrl: mock.url, apiKey: 'sk-u', models: ['mock-a', 'text-only'] })
  const [sp] = await owner.spaces.list()
  const bot = await owner.bots.create({ spaceId: sp.id, name: 'Bot báo chuỗi', mascot: 'lam' })
  await owner.bots.setModels({ id: bot.id, chain: [{ credentialId: cred.id, modelId: 'text-only' }, { credentialId: cred.id, modelId: 'mock-a' }] })
  const count = () => runtimeCalls(api).filter(([k, v]) => k === 'botUpdated' && v === bot.id).length
  let before = count()
  await owner.models.check({ credentialId: cred.id })
  expect(count()).toBe(before)
  // Kết quả cũ ghi ngược (text-only dùng được): lần Kiểm sửa lại thành chỉ trò chuyện nên phải báo.
  await api.deps.systemDb.update(schema.modelCredential).set({ toolsOk: { 'mock-a': { ok: true, at: Date.now() - 60_000 }, 'text-only': { ok: true, at: Date.now() - 60_000 } } }).where(eq(schema.modelCredential.id, cred.id))
  before = count()
  await owner.models.check({ credentialId: cred.id })
  expect(count()).toBeGreaterThan(before)
})
