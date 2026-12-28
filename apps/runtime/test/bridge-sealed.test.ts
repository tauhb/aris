// GĐ 3 đợt 4: phiên mật trong bridge chỉ thấy và chỉ gọi được danh sách trắng. Chạy apply() thật với dsh giả và runtime giả.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { WebSocketServer, type WebSocket } from 'ws'
// @ts-expect-error bridge là JS thuần chạy trong dsh
import { apply, SEALED_ALLOW_USE_TOOL as BRIDGE_SWITCH, SEALED_ALLOWED, SEALED_DENIED, sealedAllows } from '../bridge/index.js'
import { SEALED_ALLOW_USE_TOOL, SEALED_TOOL_DENIED, SEALED_TOOL_NAMES, sealedToolAllowed } from '../src/sealed/policy.ts'

test('tool issue (kể cả start_issue_work) bị từ chối trong trò chuyện mật ở cả bridge và runtime', () => {
  for (const n of ['list_issues', 'get_issue', 'create_issue', 'update_issue', 'claim_issue', 'start_issue_work']) for (const open of [false, true]) {
    expect(sealedAllows(n, open), n).toBe(false)
    expect(sealedToolAllowed(n, open), n).toBe(false)
  }
})

test('bridge và runtime cùng một danh sách và một công tắc, ở cả hai trạng thái', () => {
  expect([...SEALED_ALLOWED].sort()).toEqual([...SEALED_TOOL_NAMES].sort())
  expect(BRIDGE_SWITCH).toBe(SEALED_ALLOW_USE_TOOL)
  expect(SEALED_DENIED).toBe(SEALED_TOOL_DENIED)
  for (const n of [...SEALED_TOOL_NAMES, 'find_tool', 'use_tool', 'shell', 'web_fetch']) for (const open of [false, true]) expect(sealedAllows(n, open), `${n} ${open}`).toBe(sealedToolAllowed(n, open))
})

const DSH = ['web_search', 'web_fetch', 'subagent', 'create_goal', 'update_goal', 'skill', 'todo_write']
type Def = { name: string }
function fakeAgentCtx() {
  const own: Array<{ def: Def; when?: () => boolean }> = []
  const denies = new Set<Set<string>>()
  const hidden = (n: string) => [...denies].some((d) => d.has(n))
  const names = () => [...DSH, ...own.map((t) => t.def.name)]
  const visible = () => names().filter((n) => !hidden(n) && (own.find((t) => t.def.name === n)?.when?.() ?? true))
  return {
    visible,
    ctx: {
      tools: {
        register: (def: Def, opts?: { when?: () => boolean }) => { own.push({ def, when: opts?.when }) },
        restrict: ({ deny }: { deny: string[] }) => { const d = new Set(deny); denies.add(d); return () => { denies.delete(d) } },
        definitions: () => names().map((name) => ({ name })),
        executable: (name: string) => visible().includes(name),
      },
      systemPrompt: { section: () => {}, getSectionOrder: () => 0 },
    },
  }
}

const handlers = new Map<string, (...a: never[]) => unknown>()
const agents = new Map<string, ReturnType<typeof fakeAgentCtx> & { agent: Record<string, unknown> }>()
let skillsProvider: { list(o: unknown): Promise<unknown> }
let dispose: () => unknown
let wss: WebSocketServer, socket: WebSocket
const calls: Array<{ botId: string; tool: string }> = []
const ensured: string[] = []

beforeAll(async () => {
  wss = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  await new Promise((r) => wss.once('listening', r))
  const connected = new Promise<void>((r) => wss.on('connection', (ws) => {
    socket = ws
    ws.on('message', (raw) => {
      const m = JSON.parse(String(raw))
      if (m.type === 'hello') r()
      if (m.type === 'ensured') ensured.push(m.botId)
      if (m.type === 'computer.call') {
        calls.push({ botId: m.botId, tool: m.tool })
        ws.send(JSON.stringify({ type: 'computer.result', callId: m.callId, ok: true, text: m.tool === 'approval.check' ? '{"verdict":"allow"}' : '[]' }))
      }
    })
  }))
  const home = mkdtempSync(join(tmpdir(), 'aris-bridge-sealed-'))
  vi.stubEnv('ARIS_RUNTIME_URL', `ws://127.0.0.1:${(wss.address() as { port: number }).port}`)
  vi.stubEnv('ARIS_RUNNER_TOKEN', 't'); vi.stubEnv('ARIS_SCOPE_ID', 'space:s1'); vi.stubEnv('ARIS_WORKSPACE', home); vi.stubEnv('DSH_HOME', home)
  const open = async ({ sessionId, setup }: { sessionId: string; setup(c: unknown): Promise<void> }) => {
    const a = fakeAgentCtx()
    const agent = { id: sessionId, ctx: a.ctx, session: { id: sessionId, seq: 0 }, model: { current: () => undefined }, inbox: { append: () => {}, nextStep: [], nextTurn: [] } }
    agents.set(sessionId, { ...a, agent })
    await setup(a.ctx)
    return { agent, dispose: async () => {} }
  }
  apply({
    web: { registerFetchProvider: () => {}, registerSearchProvider: () => {} },
    skills: { registerProvider: (f: (c: unknown) => typeof skillsProvider) => { skillsProvider = f({ invalidate: () => {} }) } },
    on: (event: string, fn: (...a: never[]) => unknown) => { handlers.set(event, fn) },
    get: () => undefined,
    llm: {},
    agents: { resume: async () => { throw new Error('chưa có') }, create: open, get: () => undefined },
    effect: (f: () => () => unknown) => { dispose = f() },
  })
  await connected
}, 30_000)
afterAll(async () => { await dispose?.(); wss?.close(); vi.unstubAllEnvs() })

async function ensure(botId: string, extra: Record<string, unknown> = {}) {
  socket.send(JSON.stringify({ type: 'session.ensure', botId, model: 'c/m', chain: ['c/m'], segment: 1, kb: ['Sổ tay'], connectors: [], ...extra }))
  await vi.waitFor(() => expect(ensured).toContain(botId))
  return agents.get(`bot-${botId}#1`)!
}
const gate = (a: { agent: Record<string, unknown> }, name: string) => handlers.get('tools/pre-execute')!(
  { name, callId: `${name}-${calls.length}`, agent: a.agent, arguments: {}, signal: new AbortController().signal } as never, (async () => ({ kind: 'allow' })) as never) as Promise<{ kind: string; reason?: string }>
const OUT = ['shell', 'write_file', 'web_fetch', 'web_search', 'subagent', 'create_goal', 'skill', 'todo_write', 'remember', 'use_tool', 'find_tool', 'message_bot', 'schedule_create', 'run_code', 'tool_moi_them']

test('phiên mật chỉ thấy danh sách trắng, gọi thẳng tool khác bị từ chối trước khi tới runtime; bot.updated không mở lại', async () => {
  const s = await ensure('b1+tm', { sealed: true })
  const check = async () => {
    expect(s.visible().sort()).toEqual([...SEALED_TOOL_NAMES].sort())
    const before = calls.length
    for (const n of OUT) expect(await gate(s, n), n).toEqual({ kind: 'deny', reason: SEALED_DENIED })
    expect(calls.slice(before)).toEqual([])
    expect(await handlers.get('approval/request')!({ agent: s.agent, callId: 'a1', toolName: 'shell' } as never)).toBe('rejected')
  }
  await check()
  expect(await gate(s, 'read_file')).toEqual({ kind: 'allow' })
  expect(await skillsProvider.list({ scope: s.agent })).toEqual([])
  // Cấu hình đổi giữa phiên, kể cả tin thiếu cờ: vẫn là phiên mật.
  for (const sealed of [true, undefined]) {
    socket.send(JSON.stringify({ type: 'bot.updated', botId: 'b1+tm', chain: ['c/m'], fleet: true, sealed }))
    socket.send(JSON.stringify({ type: 'session.ensure', botId: 'b1+tm', model: 'c/m', chain: ['c/m'] }))
    const n = ensured.length
    await vi.waitFor(() => expect(ensured.length).toBeGreaterThan(n))
    await check()
  }
})

test('phiên thường không đổi', async () => {
  const s = await ensure('b1')
  for (const n of ['shell', 'web_fetch', 'subagent', 'skill', 'remember', 'use_tool']) {
    expect(s.visible(), n).toContain(n)
    expect(await gate(s, n), n).toEqual({ kind: 'allow' })
  }
})
