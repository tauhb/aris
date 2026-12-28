import { execFileSync } from 'node:child_process'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { capText, MCP_TOOLS } from '../src/mcp.ts'
import { fakeServer } from './fake-server.ts'

const KEY = 'aris_k7Qm2xPa_' + 'A'.repeat(43)
const CLI = new URL('../dist/aris.mjs', import.meta.url).pathname
let srv: Awaited<ReturnType<typeof fakeServer>>, level = 'read'

beforeAll(async () => {
  execFileSync(process.execPath, [new URL('../build.mjs', import.meta.url).pathname])
  srv = await fakeServer({
    'GET /v1/me': () => ({ json: { key: { prefix: 'k7Qm2xPa', level }, space: { id: 's1', name: 'Kế toán' }, user: { id: 'u1', name: 'Minh Anh' } } }),
    'GET /v1/bots': () => ({ json: { bots: [{ id: 'b1', name: 'Tín' }] } }),
    'GET /v1/conversations/c1/messages': () => ({ json: { messages: [{ id: 'm1', text: 'x'.repeat(30_000) }], cursor: '5' } }),
  })
}, 60_000)
afterAll(async () => { await srv?.close() })

async function connect() {
  const client = new Client({ name: 'test', version: '1.0.0' })
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [CLI, 'mcp'], env: { ARIS_URL: srv.url, ARIS_API_KEY: KEY, HOME: '/tmp', PATH: process.env.PATH! } }))
  return client
}

test('mỗi tool có mức; không tool nào cho duyệt, xoá, khoá, bí mật, memory, máy tính', () => {
  for (const t of MCP_TOOLS) expect(t.name).not.toMatch(/approv|delete|key|secret|memory|computer|archive/)
  expect(MCP_TOOLS.filter((t) => t.level === 'read').map((t) => t.name).sort()).toEqual(['get_bot', 'get_run', 'list_bots', 'list_channels', 'list_conversations', 'list_tasks', 'read_conversation', 'search_transcripts', 'whoami'])
})

test('khoá read chỉ thấy tool đọc; gọi list_bots trả đúng; kết quả dài bị cắt kèm cursor', async () => {
  level = 'read'
  const c = await connect()
  const names = (await c.listTools()).tools.map((t) => t.name)
  expect(names).toContain('list_bots'); expect(names).not.toContain('send_task'); expect(names).not.toContain('new_session'); expect(names).not.toContain('create_bot')
  const r = await c.callTool({ name: 'list_bots', arguments: {} })
  expect(JSON.stringify(r.content)).toContain('Tín')
  const long = await c.callTool({ name: 'read_conversation', arguments: { conversationId: 'c1' } })
  const text = (long.content as Array<{ text: string }>)[0]!.text
  expect(text.length).toBeLessThanOrEqual(20_200); expect(text).toContain('cursor')
  await c.close()
})

test('khoá manage thấy đủ tool; lỗi API thành isError với câu tiếng Việt', async () => {
  level = 'manage'
  const c = await connect()
  const names = (await c.listTools()).tools.map((t) => t.name)
  for (const n of ['send_task', 'wait_run', 'stop_run', 'new_session', 'create_bot', 'update_bot', 'update_channel', 'create_task', 'update_task', 'apply_team']) expect(names).toContain(n)
  const r = await c.callTool({ name: 'get_bot', arguments: { botId: 'khong-co' } })
  expect(r.isError).toBe(true); expect(JSON.stringify(r.content)).toContain('Không tìm thấy')
  await c.close()
})

test('capText cắt đúng trần', () => {
  expect(capText({ a: 'x'.repeat(50) }, 30).length).toBeLessThanOrEqual(30 + 200)
})

test('id sai dạng bị chặn, không request nào tới server; lệnh ghi gửi đúng method, đường dẫn, thân', async () => {
  level = 'manage'
  const seen = srv.seen
  seen.length = 0
  const c = await connect()
  seen.length = 0
  for (const [name, args] of [['get_bot', { botId: '../x' }], ['get_bot', { botId: 'a?b' }], ['stop_run', { runId: 'r1/../x' }], ['read_conversation', { conversationId: 'a#b' }]] as const) {
    const r = await c.callTool({ name, arguments: args }).catch(() => ({ isError: true }))
    expect(r.isError).toBe(true)
  }
  expect(seen).toEqual([])
  const calls: Array<[string, Record<string, unknown>]> = [
    ['send_task', { botId: 'b1', input: 'Làm đi', conversationId: 'c1' }],
    ['stop_run', { runId: 'r1' }],
    ['update_bot', { botId: 'b1', name: 'Tín 2' }],
    ['update_task', { taskId: 't1', botId: 'b1', state: 'done' }],
    ['update_channel', { channelId: 'ch1', defaultBotId: null }],
    ['apply_team', { file: '# đội' }],
    ['wait_run', { runId: 'r1', team: true }],
  ]
  for (const [name, arguments_] of calls) await c.callTool({ name, arguments: arguments_ })
  await c.close()
  expect(seen.map((s) => [s.method, s.path, s.body])).toEqual([
    ['POST', '/v1/bots/b1/runs', { input: 'Làm đi', conversationId: 'c1' }],
    ['POST', '/v1/runs/r1/stop', {}],
    ['PATCH', '/v1/bots/b1', { name: 'Tín 2' }],
    ['PATCH', '/v1/tasks/t1', { botId: 'b1', state: 'done' }],
    ['PATCH', '/v1/channels/ch1', { defaultBotId: null }],
    ['POST', '/v1/teams/apply', { file: '# đội', dryRun: true }],
    ['GET', '/v1/runs/r1?wait=50&waitFor=team', undefined],
  ])
})
