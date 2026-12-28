import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, runMigrations, schema, type Db } from '@aris/db'
import { AgentDetect } from '../src/agents/detect.ts'
import { HandError } from '../src/computers/hub.ts'

let t: TestDatabase, db: Db, end: () => Promise<void>

const EMAIL = 'chu-may@bi-mat.vn'

/** Hub giả: `agent.detect` trả theo biến, luồng giả nói đúng dạng đã đo từ Codex 0.160.0. */
function fakeHub() {
  const state = {
    online: new Set(['may1']), detect: { agents: [{ id: 'codex', found: true, version: '0.160.0' }], policyBlocks: false } as unknown,
    account: { account: { type: 'chatgpt', email: EMAIL, planType: 'plus' }, requiresOpenaiAuth: true } as unknown,
    opened: [] as Array<{ machineId: string; params: unknown }>, methods: [] as string[], closed: 0, rateError: false,
    openError: null as Error | null,
  }
  const hub = {
    online: (id: string) => state.online.has(id),
    call: async <T,>(_id: string, method: string): Promise<T> => { if (method !== 'agent.detect') throw new Error(method); if (state.detect instanceof Error) throw state.detect; return state.detect as T },
    openStream: async (machineId: string, params: unknown) => {
      if (state.openError) throw state.openError
      state.opened.push({ machineId, params })
      let data: (b: Buffer) => void = () => {}
      const reply = (id: number, result: unknown) => data(Buffer.from(`${JSON.stringify({ id, result })}\n`))
      return {
        id: 1, resize: async () => {},
        write(b: Buffer) {
          const m = JSON.parse(b.toString())
          state.methods.push(m.method)
          if (m.method === 'initialize') reply(m.id, { userAgent: 'x', codexHome: '/h/.codex' })
          if (m.method === 'account/read') reply(m.id, state.account)
          if (m.method === 'model/list') reply(m.id, m.params?.cursor
            ? { data: [{ id: 'gpt-6-luna', hidden: false }], nextCursor: null }
            : { data: [{ id: 'gpt-6.1-sol', hidden: false }, { id: 'an-di', hidden: true }], nextCursor: 'trang2' })
          if (m.method === 'account/rateLimits/read') {
            if (state.rateError) data(Buffer.from(`${JSON.stringify({ id: m.id, error: { code: -32600, message: 'không có' } })}\n`))
            else reply(m.id, { rateLimits: { primary: { usedPercent: 2, windowDurationMins: 300, resetsAt: 111 }, secondary: { usedPercent: 87, windowDurationMins: 10080, resetsAt: 222 }, planType: 'plus' } })
          }
        },
        close() { state.closed += 1 },
        onData(cb: (b: Buffer) => void) { data = cb },
        onEnd() {},
      }
    },
  }
  return { state, hub }
}

const rowOf = async (id = 'may1') => (await db.select().from(schema.machineAgent).where(eq(schema.machineAgent.computerId, id)))[0]

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1', isPersonal: true })
  await db.insert(schema.computer).values([
    { id: 'may1', orgId: 'o1', spaceId: 's1', kind: 'team', target: 'device', provider: 'external', state: 'running' },
    { id: 'may2', orgId: 'o1', spaceId: 's1', kind: 'team', target: 'remote', provider: 'external', state: 'running' },
    { id: 'hop', orgId: 'o1', spaceId: 's1', kind: 'team', target: 'sandbox', provider: 'docker', state: 'running' },
  ])
})
afterAll(async () => { await end(); await t?.drop() })
beforeEach(async () => { await db.delete(schema.machineAgent) })

test('có Codex: mở luồng, đọc tài khoản, model, hạn mức rồi đóng; không lưu email', async () => {
  const { state, hub } = fakeHub()
  await new AgentDetect({ db, hub }).detect('may1')
  expect(state.methods).toEqual(['initialize', 'initialized', 'account/read', 'model/list', 'model/list', 'account/rateLimits/read'])
  expect(state.closed).toBe(1)
  expect(state.opened[0]).toMatchObject({ machineId: 'may1', params: { kind: 'agent', agent: 'codex' } })
  const r = await rowOf()
  expect(r).toMatchObject({
    orgId: 'o1', agent: 'codex', found: true, version: '0.160.0', accountType: 'chatgpt', planType: 'plus', policyBlocks: false,
    models: ['gpt-6.1-sol', 'gpt-6-luna'], rateLimits: { shortPercent: 2, shortResetAt: 111, weekPercent: 87, weekResetAt: 222 },
  })
  expect(JSON.stringify(r)).not.toContain(EMAIL)
})

test('không có Codex: found false và không mở luồng', async () => {
  const { state, hub } = fakeHub()
  state.detect = { agents: [{ id: 'codex', found: false, version: null }], policyBlocks: false }
  await new AgentDetect({ db, hub }).detect('may1')
  expect(state.opened).toEqual([])
  expect(await rowOf()).toMatchObject({ found: false, version: null, accountType: null, models: [] })
})

test('gỡ Codex sau khi đã thấy: dòng cũ về chưa thấy, không giữ model và gói', async () => {
  const { state, hub } = fakeHub()
  const d = new AgentDetect({ db, hub })
  await d.detect('may1')
  state.detect = { agents: [{ id: 'codex', found: false, version: null }], policyBlocks: false }
  await d.detect('may1')
  expect(await rowOf()).toMatchObject({ found: false, planType: null, models: [], rateLimits: null })
})

test('chưa đăng nhập: có Codex, không có tài khoản, không hỏi hạn mức', async () => {
  const { state, hub } = fakeHub()
  state.account = { account: null, requiresOpenaiAuth: true }
  await new AgentDetect({ db, hub }).detect('may1')
  expect(state.methods).not.toContain('account/rateLimits/read')
  expect(await rowOf()).toMatchObject({ found: true, accountType: null, planType: null, rateLimits: null })
})

test('máy có luật chặn: ghi policyBlocks, không mở luồng, giữ gói đã biết', async () => {
  const { state, hub } = fakeHub()
  const d = new AgentDetect({ db, hub })
  await d.detect('may1')
  state.opened = []
  state.detect = { agents: [{ id: 'codex', found: true, version: '0.160.0' }], policyBlocks: true }
  await d.detect('may1')
  expect(state.opened).toEqual([])
  expect(await rowOf()).toMatchObject({ found: true, policyBlocks: true, planType: 'plus' })
})

test('không đọc được hạn mức thì vẫn lưu phần còn lại', async () => {
  const { state, hub } = fakeHub()
  state.rateError = true
  await new AgentDetect({ db, hub }).detect('may1')
  expect(await rowOf()).toMatchObject({ found: true, planType: 'plus', rateLimits: null })
})

test('máy tắt giữa chừng hoặc hand bản cũ: giữ kết quả cũ, không ném lỗi', async () => {
  const { state, hub } = fakeHub()
  const d = new AgentDetect({ db, hub })
  await d.detect('may1')
  state.detect = new HandError('MACHINE_LOST', 'mất kết nối')
  await expect(d.detect('may1')).resolves.toBeUndefined()
  expect(await rowOf()).toMatchObject({ found: true, planType: 'plus' })
  state.detect = { agents: [{ id: 'codex', found: true, version: '0.161.0' }], policyBlocks: false }
  state.openError = new HandError('DENIED', 'không mở được')
  await d.detect('may1')
  expect(await rowOf()).toMatchObject({ found: true, version: '0.161.0', planType: 'plus' })
})

test('máy sandbox không dò', async () => {
  const { state, hub } = fakeHub()
  state.online.add('hop')
  await new AgentDetect({ db, hub }).online('hop')
  expect(state.opened).toEqual([])
  expect(await rowOf('hop')).toBeUndefined()
})

test('máy lên mạng thì dò; định kỳ dò lại máy còn online, máy tắt thì giữ nguyên', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  try {
    const { state, hub } = fakeHub()
    const d = new AgentDetect({ db, hub, everyMs: 600_000 })
    await d.online('may1')
    expect(state.opened.length).toBe(1)
    d.start()
    await vi.advanceTimersByTimeAsync(600_000)
    await d.idle()
    expect(state.opened.length).toBe(2)
    state.online.delete('may1')
    await vi.advanceTimersByTimeAsync(600_000)
    await d.idle()
    expect(state.opened.length).toBe(2)
    expect(await rowOf()).toMatchObject({ found: true })
    d.stop()
  } finally { vi.useRealTimers() }
})

test('hai lần dò cùng lúc trên một máy chỉ chạy một lần', async () => {
  const { state, hub } = fakeHub()
  const d = new AgentDetect({ db, hub })
  await Promise.all([d.detect('may1'), d.detect('may1')])
  expect(state.opened.length).toBe(1)
})

test('bấm kiểm tra lại giữa lúc đang dò: dò thêm đúng một lần, kết quả là trạng thái mới', async () => {
  const { state, hub } = fakeHub()
  let calls = 0
  const call = hub.call
  const counted = { ...hub, call: <T,>(id: string, method: string) => { calls += 1; return call<T>(id, method) } }
  const d = new AgentDetect({ db, hub: counted as never })
  const first = d.detect('may1')
  // Lần đang chạy có thể đã đọc xong trước khi người dùng đăng xuất; các yêu cầu giữa chừng gộp thành một lần dò sau.
  const again = [d.refresh('may1'), d.refresh('may1'), d.refresh('may1')]
  await first
  state.account = { account: null, requiresOpenaiAuth: true }
  await Promise.all(again)
  await d.idle()
  expect(calls).toBe(2)
  expect((await rowOf())!.accountType).toBeNull()
})

test('đăng nhập: máy xin mã bằng device code; xong thì dò lại và đóng luồng; đang chờ thì trả lại đúng mã', async () => {
  const { state, hub } = fakeHub()
  const orig = hub.openStream
  let push: (m: unknown) => void = () => {}
  const started: unknown[] = []
  hub.openStream = async (id: string, params: unknown) => {
    const s = await orig(id, params)
    const write = s.write.bind(s)
    return { ...s,
      onData(cb: (b: Buffer) => void) { push = (m) => cb(Buffer.from(`${JSON.stringify(m)}\n`)); s.onData(cb) },
      write(b: Buffer) {
        const m = JSON.parse(b.toString())
        if (m.method === 'account/login/start') { started.push(m.params); setImmediate(() => push({ id: m.id, result: { type: 'chatgptDeviceCode', loginId: 'l1', verificationUrl: 'https://auth.openai.com/d', userCode: 'AB12-CD345' } })); return }
        write(b)
      } }
  }
  const d = new AgentDetect({ db, hub })
  const code = await d.login('may1', 'codex')
  expect(code).toEqual({ verificationUrl: 'https://auth.openai.com/d', userCode: 'AB12-CD345' })
  expect(started).toEqual([{ type: 'chatgptDeviceCode' }])
  expect(await d.login('may1', 'codex')).toEqual(code)
  expect(state.opened.length).toBe(1)
  expect(await rowOf()).toBeUndefined()
  push({ method: 'account/login/completed', params: { loginId: 'l1', success: true, error: null } })
  expect(state.closed).toBe(1)
  await d.idle()
  expect(await rowOf()).toMatchObject({ found: true, planType: 'plus' })
})

test('huỷ đăng nhập gọi account/login/cancel rồi đóng luồng', async () => {
  const { state, hub } = fakeHub()
  const orig = hub.openStream
  hub.openStream = async (id: string, params: unknown) => {
    const s = await orig(id, params)
    let cb: (b: Buffer) => void = () => {}
    const write = s.write.bind(s)
    return { ...s,
      onData(c: (b: Buffer) => void) { cb = c; s.onData(c) },
      write(b: Buffer) {
        const m = JSON.parse(b.toString())
        if (m.method === 'account/login/start') { setImmediate(() => cb(Buffer.from(`${JSON.stringify({ id: m.id, result: { loginId: 'l1', verificationUrl: 'u', userCode: 'c' } })}\n`))); return }
        if (m.method === 'account/login/cancel') { state.methods.push(`${m.method}:${m.params.loginId}`); setImmediate(() => cb(Buffer.from(`${JSON.stringify({ id: m.id, result: { status: 'canceled' } })}\n`))); return }
        write(b)
      } }
  }
  const d = new AgentDetect({ db, hub })
  await d.login('may1', 'codex')
  await d.loginCancel('may1', 'codex')
  expect(state.methods).toContain('account/login/cancel:l1')
  expect(state.closed).toBe(1)
})
