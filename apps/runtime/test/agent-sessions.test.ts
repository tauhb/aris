import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, runMigrations, schema, type Db } from '@aris/db'
import { AgentSessions } from '../src/agents/sessions.ts'
import { HandError } from '../src/computers/hub.ts'
import type { BridgeMessage } from '../src/projector.ts'

let t: TestDatabase, db: Db, end: () => Promise<void>
const THREAD = '01a1aa1e-b51b-74a3-b23c-0fe6e0dab7a1'
const THREAD2 = '01a1aa1e-b51b-74a3-b23c-0fe6e0dab7a2'

/** App-server giả: trả đúng dạng đã đo; `auto` tự kết thúc mỗi lượt. Có thể đẩy sự kiện và yêu cầu bất kỳ. */
function fakeServer(o: { auto?: boolean; account?: unknown; resumeError?: { code: number; message: string } } = {}) {
  const sv = {
    sent: [] as any[], opens: 0, closed: 0, openError: null as Error | null,
    online: true, replies: [] as any[],
    push(m: unknown) { sv.data(Buffer.from(`${JSON.stringify(m)}\n`)) },
    data: (_b: Buffer) => {}, end: () => {},
    finishTurn(status = 'completed', error: unknown = null, id = 'turn-1') { sv.push({ method: 'turn/completed', params: { threadId: THREAD, turn: { id, status, error } } }) },
    calls: (m: string) => sv.sent.filter((x) => x.method === m),
  }
  const hub = {
    online: () => sv.online,
    openStream: async () => {
      if (sv.openError) throw sv.openError
      sv.opens += 1
      return {
        write(b: Buffer) {
          const m = JSON.parse(b.toString())
          sv.sent.push(m)
          if (m.method === undefined) { sv.replies.push(m); return }
          const reply = (result: unknown) => setImmediate(() => sv.push({ id: m.id, result }))
          if (m.method === 'initialize') reply({ userAgent: 'x' })
          if (m.method === 'account/read') reply(o.account === undefined ? { account: { type: 'chatgpt', planType: 'plus' } } : o.account)
          if (m.method === 'thread/start') reply({ thread: { id: THREAD } })
          if (m.method === 'thread/resume') {
            if (o.resumeError) setImmediate(() => sv.push({ id: m.id, error: o.resumeError }))
            else reply({ thread: { id: m.params.threadId } })
          }
          if (m.method === 'turn/start') {
            const n = sv.calls('turn/start').length
            reply({ turn: { id: `turn-${n}`, status: 'inProgress' } })
            if (o.auto) setImmediate(() => { sv.push({ method: 'turn/started', params: { turn: { id: `turn-${n}` } } }); sv.finishTurn('completed', null, `turn-${n}`) })
          }
          if (m.method === 'turn/interrupt') reply({})
        },
        close() { sv.closed += 1 },
        onData(cb: (b: Buffer) => void) { sv.data = cb },
        onEnd(cb: () => void) { sv.end = cb },
      }
    },
  }
  return { sv, hub }
}

const tick = () => new Promise((r) => setTimeout(r, 15))
const until = async (ok: () => boolean) => { for (let i = 0; i < 200 && !ok(); i++) await tick(); expect(ok()).toBe(true) }

function setup(fake = fakeServer({ auto: true }), extra: Record<string, unknown> = {}) {
  const out: BridgeMessage[] = []
  const asks: any[] = []
  const outcome = { value: 'allowed' as string }
  const s = new AgentSessions({
    db, hub: fake.hub, deliver: (m) => { out.push(m) },
    approvals: { ask: async (p: any) => { asks.push(p); return outcome.value as never } }, ...extra,
  })
  return { s, out, asks, outcome, sv: fake.sv }
}

const ended = (out: BridgeMessage[], runId: string) => out.find((m) => m.runId === runId && m.eventType === 'turn/end')

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1', isPersonal: true })
  await db.insert(schema.computer).values({ id: 'may1', orgId: 'o1', spaceId: 's1', kind: 'team', target: 'device', provider: 'external', state: 'running' })
})
afterAll(async () => { await end(); await t?.drop() })
beforeEach(async () => {
  await db.delete(schema.bot)
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris', instructions: 'Trả lời ngắn', engine: 'agent', agent: 'codex', agentComputerId: 'may1', agentModel: 'gpt-6-luna' })
})
afterEach(() => { vi.useRealTimers() })

test('lượt đầu: khởi tạo, thread/start theo hồ sơ của hand, lưu thread, gửi lượt', async () => {
  const { s, out, sv } = setup()
  await s.send({ botId: 'b1', runId: 'r1', text: 'chào' })
  await until(() => !!ended(out, 'r1'))
  expect(sv.sent.filter((m) => m.method).map((m) => m.method)).toEqual(['initialize', 'initialized', 'account/read', 'thread/start', 'turn/start'])
  const start = sv.calls('thread/start')[0].params
  expect(start).toMatchObject({ model: 'gpt-6-luna', approvalPolicy: 'untrusted' })
  expect(start.developerInstructions).toContain('Trả lời ngắn')
  expect(start.sandbox).toBeUndefined()
  expect(start.ephemeral).toBeUndefined()
  expect(sv.calls('turn/start')[0].params).toMatchObject({ threadId: THREAD, model: 'gpt-6-luna', input: [{ type: 'text', text: 'chào' }] })
  expect((await db.select().from(schema.botAgentSession).where(eq(schema.botAgentSession.botId, 'b1')))[0]).toMatchObject({ threadId: THREAD, orgId: 'o1' })
  expect(out.find((m) => m.eventType === 'turn/start')).toMatchObject({ botId: 'b1', runId: 'r1' })
})

test('ảnh đính kèm đi kèm lượt', async () => {
  const { s, out, sv } = setup()
  await s.send({ botId: 'b1', runId: 'r1', text: 'xem', images: [{ data: 'QUJD', mediaType: 'image/png' }] })
  await until(() => !!ended(out, 'r1'))
  expect(sv.calls('turn/start')[0].params.input[1]).toEqual({ type: 'image', url: 'data:image/png;base64,QUJD' })
})

test('lượt sau cùng tiến trình dùng lại thread, không mở lại', async () => {
  const { s, out, sv } = setup()
  await s.send({ botId: 'b1', runId: 'r1', text: 'a' })
  await until(() => !!ended(out, 'r1'))
  await s.send({ botId: 'b1', runId: 'r2', text: 'b' })
  await until(() => !!ended(out, 'r2'))
  expect(sv.opens).toBe(1)
  expect(sv.calls('thread/start')).toHaveLength(1)
  expect(sv.calls('turn/start')).toHaveLength(2)
})

test('tiến trình mất thì lần sau thread/resume đúng thread đã lưu', async () => {
  const f = fakeServer({ auto: true })
  const { s, out, sv } = setup(f)
  await s.send({ botId: 'b1', runId: 'r1', text: 'a' })
  await until(() => !!ended(out, 'r1'))
  sv.end()
  await s.send({ botId: 'b1', runId: 'r2', text: 'b' })
  await until(() => !!ended(out, 'r2'))
  expect(sv.opens).toBe(2)
  expect(sv.calls('thread/resume')[0].params).toMatchObject({ threadId: THREAD, model: 'gpt-6-luna', approvalPolicy: 'untrusted' })
  expect(sv.calls('thread/start')).toHaveLength(1)
})

test('threadId sai dạng trong DB bị bỏ, mở phiên mới', async () => {
  await db.insert(schema.botAgentSession).values({ botId: 'b1', orgId: 'o1', threadId: '../../etc/passwd' })
  const { s, out, sv } = setup()
  await s.send({ botId: 'b1', runId: 'r1', text: 'a' })
  await until(() => !!ended(out, 'r1'))
  expect(sv.calls('thread/resume')).toEqual([])
  expect(sv.calls('thread/start')).toHaveLength(1)
})

test('không tìm thấy phiên trên máy: mở phiên mới và báo mạch đã đứt', async () => {
  await db.insert(schema.botAgentSession).values({ botId: 'b1', orgId: 'o1', threadId: THREAD2 })
  const { s, out, sv } = setup(fakeServer({ auto: true, resumeError: { code: -32600, message: 'no rollout found for thread id x' } }))
  await s.send({ botId: 'b1', runId: 'r1', text: 'a' })
  await until(() => !!ended(out, 'r1'))
  expect(sv.calls('thread/start')).toHaveLength(1)
  expect(out.find((m) => m.type === 'agent.step')).toMatchObject({ text: expect.stringContaining('không nhớ các tin trước') })
  expect((await db.select().from(schema.botAgentSession))[0]!.threadId).toBe(THREAD)
})

test('rảnh quá hạn thì đóng tiến trình, lần sau mở lại', async () => {
  const { s, out, sv } = setup(fakeServer({ auto: true }), { idleMs: 30 })
  await s.send({ botId: 'b1', runId: 'r1', text: 'a' })
  await until(() => !!ended(out, 'r1'))
  await until(() => sv.closed === 1)
  await s.send({ botId: 'b1', runId: 'r2', text: 'b' })
  await until(() => !!ended(out, 'r2'))
  expect(sv.opens).toBe(2)
})

test('nút Dừng gọi turn/interrupt đúng lượt', async () => {
  const { s, out, sv } = setup(fakeServer())
  await s.send({ botId: 'b1', runId: 'r1', text: 'a' })
  await until(() => sv.calls('turn/start').length === 1)
  await tick()
  await s.cancel('b1')
  expect(sv.calls('turn/interrupt')[0].params).toEqual({ threadId: THREAD, turnId: 'turn-1' })
  sv.finishTurn('interrupted')
  await until(() => !!ended(out, 'r1'))
  expect(ended(out, 'r1')).toMatchObject({ data: { reason: { kind: 'cancelled' } } })
})

test('tin mới giữa lượt xếp hàng, xong lượt trước mới gửi', async () => {
  const { s, out, sv } = setup(fakeServer())
  await s.send({ botId: 'b1', runId: 'r1', text: 'a' })
  await until(() => sv.calls('turn/start').length === 1)
  await tick()
  await s.send({ botId: 'b1', runId: 'r2', text: 'b' })
  await tick()
  expect(sv.calls('turn/start')).toHaveLength(1)
  sv.finishTurn()
  await until(() => sv.calls('turn/start').length === 2)
  expect(sv.calls('turn/start')[1].params.input[0].text).toBe('b')
  sv.finishTurn('completed', null, 'turn-2')
  await until(() => !!ended(out, 'r2'))
})

test('Dừng bỏ luôn lượt đang xếp hàng', async () => {
  const { s, out, sv } = setup(fakeServer())
  await s.send({ botId: 'b1', runId: 'r1', text: 'a' })
  await until(() => sv.calls('turn/start').length === 1)
  await tick()
  await s.send({ botId: 'b1', runId: 'r2', text: 'b' })
  await s.cancel('b1')
  expect(ended(out, 'r2')).toMatchObject({ data: { reason: { kind: 'cancelled' } } })
  sv.finishTurn('interrupted')
  await tick()
  expect(sv.calls('turn/start')).toHaveLength(1)
})

test('luồng đứt giữa lượt thì lượt đó và lượt đang xếp hàng đều báo lỗi', async () => {
  const { s, out, sv } = setup(fakeServer())
  await s.send({ botId: 'b1', runId: 'r1', text: 'a' })
  await until(() => sv.calls('turn/start').length === 1)
  await tick()
  await s.send({ botId: 'b1', runId: 'r2', text: 'b' })
  sv.online = false
  sv.end()
  await until(() => out.filter((m) => m.type === 'error').length === 2)
  expect(out.find((m) => m.type === 'error' && m.runId === 'r1')).toMatchObject({ message: expect.stringContaining('đang tắt') })
})

test('phân loại lỗi có hướng dẫn', async () => {
  const offline = setup(); offline.sv.online = false
  await expect(offline.s.send({ botId: 'b1', runId: 'r1', text: 'a' })).rejects.toThrow(/đang tắt/)
  const missing = setup(); missing.sv.openError = new HandError('NOT_FOUND', 'máy chưa cài Codex')
  await expect(missing.s.send({ botId: 'b1', runId: 'r1', text: 'a' })).rejects.toThrow(/chưa cài Codex/)
  const blocked = setup(); blocked.sv.openError = new HandError('DENIED', 'luật lệnh')
  await expect(blocked.s.send({ botId: 'b1', runId: 'r1', text: 'a' })).rejects.toThrow(/policy\.json/)
  const lost = setup(); lost.sv.openError = new HandError('MACHINE_OFFLINE', 'x')
  await expect(lost.s.send({ botId: 'b1', runId: 'r1', text: 'a' })).rejects.toThrow(/đang tắt/)
  const auth = setup(fakeServer({ account: { account: null, requiresOpenaiAuth: true } }))
  await expect(auth.s.send({ botId: 'b1', runId: 'r1', text: 'a' })).rejects.toThrow(/chưa đăng nhập/)
  expect(auth.sv.calls('thread/start')).toEqual([])
})

test('hết hạn mức trong lượt: lời báo nói rõ không tự chuyển model', async () => {
  const { s, out, sv } = setup(fakeServer())
  await s.send({ botId: 'b1', runId: 'r1', text: 'a' })
  await until(() => sv.calls('turn/start').length === 1)
  await tick()
  sv.finishTurn('failed', { message: 'x', codexErrorInfo: 'usageLimitExceeded' })
  await until(() => !!ended(out, 'r1'))
  expect(ended(out, 'r1')).toMatchObject({ data: { reason: { kind: 'error', message: expect.stringContaining('không tự chuyển model') } } })
})

test('công ty tắt nhà cung cấp riêng thì lượt báo lỗi, không mở Codex', async () => {
  await db.update(schema.organization).set({ allowPersonalProviders: false }).where(eq(schema.organization.id, 'o1'))
  try {
    const { s, sv } = setup()
    await expect(s.send({ botId: 'b1', runId: 'r1', text: 'a' })).rejects.toThrow(/đã tắt nhà cung cấp riêng/)
    expect(sv.opens).toBe(0)
  } finally { await db.update(schema.organization).set({ allowPersonalProviders: true }).where(eq(schema.organization.id, 'o1')) }
})

test('chế độ Không hỏi dùng never, hồ sơ vẫn do hand đặt', async () => {
  await db.update(schema.bot).set({ approvalMode: 'never' }).where(eq(schema.bot.id, 'b1'))
  const { s, out, sv } = setup()
  await s.send({ botId: 'b1', runId: 'r1', text: 'a' })
  await until(() => !!ended(out, 'r1'))
  expect(sv.calls('thread/start')[0].params).toMatchObject({ approvalPolicy: 'never' })
  expect(sv.calls('thread/start')[0].params.sandbox).toBeUndefined()
  expect(sv.calls('turn/start')[0].params.approvalPolicy).toBe('never')
})

describe_approvals()
function describe_approvals() {
  const askCmd = { kind: 'command', threadId: THREAD, turnId: 'turn-1', itemId: 'e1', command: '/bin/zsh -lc "touch a.txt"', cwd: '/lam-viec', proposedExecpolicyAmendment: ['/bin/zsh', '-lc', 'touch a.txt'] }
  const begin = async (outcome: string) => {
    const x = setup(fakeServer())
    x.outcome.value = outcome
    await x.s.send({ botId: 'b1', runId: 'r1', text: 'a' })
    await until(() => x.sv.calls('turn/start').length === 1)
    await tick()
    return x
  }

  test('duyệt lệnh hiện thẻ có lệnh và thư mục; Cho phép trả accept', async () => {
    const { asks, sv } = await begin('allowed')
    sv.push({ id: 40, method: 'item/commandExecution/requestApproval', params: askCmd })
    await until(() => sv.replies.some((r) => r.id === 40))
    expect(asks[0]).toMatchObject({ computerId: 'may1', botId: 'b1', runId: 'r1', ask: { kind: 'command', command: 'touch a.txt', cwd: '/lam-viec' } })
    expect(sv.replies.find((r) => r.id === 40).result).toEqual({ decision: 'accept' })
  })

  test.each([['denied', 'decline'], ['timeout', 'cancel'], ['cancelled', 'cancel']])('thẻ %s trả %s', async (outcome, decision) => {
    const { sv } = await begin(outcome)
    sv.push({ id: 41, method: 'item/commandExecution/requestApproval', params: askCmd })
    await until(() => sv.replies.some((r) => r.id === 41))
    expect(sv.replies.find((r) => r.id === 41).result).toEqual({ decision })
  })

  test('thẻ duyệt chờ lời giữa lượt đã đến trước nó ghi xong', async () => {
    const fake = fakeServer()
    let release = () => {}
    const order: string[] = []
    const s = new AgentSessions({
      db, hub: fake.hub,
      deliver: (m) => { if (m.type !== 'agent.step') return; return new Promise<void>((r) => { release = () => { order.push('step'); r() } }) },
      approvals: { ask: async () => { order.push('ask'); return 'allowed' } },
    })
    await s.send({ botId: 'b1', runId: 'r1', text: 'a' })
    await until(() => fake.sv.calls('turn/start').length === 1)
    await tick()
    fake.sv.push({ method: 'item/completed', params: { item: { type: 'agentMessage', id: 'm', text: 'giữa lượt', phase: 'commentary' } } })
    fake.sv.push({ id: 47, method: 'item/commandExecution/requestApproval', params: askCmd })
    await tick()
    expect(order).toEqual([])
    release()
    await until(() => fake.sv.replies.some((r) => r.id === 47))
    expect(order).toEqual(['step', 'ask'])
  })

  test('không bao giờ trả quyết định nới luật', async () => {
    const { sv } = await begin('allowed')
    sv.push({ id: 42, method: 'item/commandExecution/requestApproval', params: { ...askCmd, availableDecisions: ['accept', { acceptWithExecpolicyAmendment: {} }, 'cancel'] } })
    await until(() => sv.replies.some((r) => r.id === 42))
    expect(JSON.stringify(sv.replies)).not.toContain('Amendment')
    expect(JSON.stringify(sv.replies)).not.toContain('ForSession')
  })

  test('sửa tệp: thẻ nêu đúng tệp lấy từ item đã bắt đầu', async () => {
    const { asks, sv } = await begin('allowed')
    sv.push({ method: 'item/started', params: { item: { type: 'fileChange', id: 'f1', status: 'inProgress', changes: [{ path: '/lam-viec/a.md', kind: { type: 'update' }, diff: '' }, { path: '/lam-viec/b.md', kind: { type: 'update' }, diff: '' }] } } })
    sv.push({ id: 43, method: 'item/fileChange/requestApproval', params: { threadId: THREAD, turnId: 'turn-1', itemId: 'f1', startedAtMs: 1 } })
    await until(() => sv.replies.some((r) => r.id === 43))
    expect(asks[0].ask).toEqual({ kind: 'write', path: '/lam-viec/a.md và 1 tệp khác' })
    expect(sv.replies.find((r) => r.id === 43).result).toEqual({ decision: 'accept' })
  })

  test('yêu cầu nới quyền luôn bị từ chối, không có thẻ', async () => {
    const { asks, sv } = await begin('allowed')
    sv.push({ id: 44, method: 'item/permissions/requestApproval', params: { threadId: THREAD, turnId: 'turn-1', itemId: 'p', cwd: '/', reason: 'cần thêm', permissions: { network: { enabled: true } } } })
    await until(() => sv.replies.some((r) => r.id === 44))
    expect(asks).toEqual([])
    expect(sv.replies.find((r) => r.id === 44).result).toEqual({ permissions: {}, scope: 'turn' })
  })

  test('yêu cầu lạ trả -32601 ngay, không treo lượt', async () => {
    const { sv } = await begin('allowed')
    sv.push({ id: 45, method: 'item/tool/requestUserInput', params: {} })
    sv.push({ id: 46, method: 'account/chatgptAuthTokens/refresh', params: {} })
    await until(() => sv.replies.some((r) => r.id === 46))
    expect(sv.replies.find((r) => r.id === 45).error.code).toBe(-32601)
    expect(sv.replies.find((r) => r.id === 46).error.code).toBe(-32601)
  })
}
