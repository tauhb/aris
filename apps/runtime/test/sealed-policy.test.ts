// GĐ 3 đợt 4: trò chuyện mật chỉ có tool đọc và ask_user. Danh sách trắng: tool mới không tự vào.
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, runMigrations, schema, type Db } from '@aris/db'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
// @ts-expect-error bridge là JS thuần chạy trong dsh
import * as bridge from '../bridge/index.js'
import { createSealedScreen, SEALED_ALLOW_USE_TOOL, SEALED_TOOL_DENIED, SEALED_TOOL_NAMES, sealedCallAllowed, sealedToolAllowed } from '../src/sealed/policy.ts'
import { groupSession, guestSession, personSession, privateSession } from '../src/session-key.ts'

type Tool = { name: string; call?: string }
const isTool = (x: unknown): x is Tool => !!x && typeof x === 'object' && typeof (x as Tool).name === 'string' && 'parameters' in x
/** Mọi tool bridge khai, lấy từ chính module (mảng mới thêm cũng được quét). */
const all: Array<Tool & { memory: boolean }> = Object.entries(bridge as Record<string, unknown>).flatMap(([key, v]) =>
  (Array.isArray(v) ? v : [v]).filter(isTool).map((t) => ({ ...t, memory: key === 'MEMORY_TOOLS' })))
/** Tool chạy ngay trong bridge, không có lời gọi sang runtime. */
const LOCAL = ['read_result', 'search_history', 'read_history']

test('tool được phép đúng bằng danh sách; mọi tool khác của bridge bị chặn', () => {
  const names = [...new Set(all.map((t) => t.name))]
  expect(names.length).toBeGreaterThan(60)
  expect(names.filter((n) => sealedToolAllowed(n)).sort()).toEqual([...SEALED_TOOL_NAMES].sort())
  for (const n of ['search_files', 'web_search', 'web_fetch', 'subagent', 'create_goal', 'skill', 'tool_moi_them', 'shell', 'remember', 'message_bot', 'read_bot_message', 'schedule_create']) expect(sealedToolAllowed(n), n).toBe(false)
})

test('mỗi tool được phép có đúng lời gọi runtime; không lời gọi nào khác lọt', () => {
  const callOf = (t: (typeof all)[number]) => t.call ?? (t.memory ? `memory.${t.name}` : t.name)
  for (const t of all) {
    if (LOCAL.includes(t.name)) continue
    expect(sealedCallAllowed(callOf(t)), callOf(t)).toBe(sealedToolAllowed(t.name))
  }
  for (const c of ['memory.durable', 'approval.check', 'secrets.redact', 'run.taint']) expect(sealedCallAllowed(c), c).toBe(true)
  for (const c of ['approval.request', 'run.inheritTaint', 'search_files', 'group.read', 'skills.list', 'skills.read', 'search.card', 'memory.remember', 'table.add', 'tool_moi_them']) expect(sealedCallAllowed(c), c).toBe(false)
})

test('Q1: use_tool đang đóng; mở công tắc thì thêm đúng find_tool và use_tool', () => {
  expect(SEALED_ALLOW_USE_TOOL).toBe(false)
  for (const [tool, call] of [['find_tool', 'connectors.find'], ['use_tool', 'connectors.use']] as const) {
    expect(sealedToolAllowed(tool)).toBe(false); expect(sealedCallAllowed(call)).toBe(false)
    expect(sealedToolAllowed(tool, true)).toBe(true); expect(sealedCallAllowed(call, true)).toBe(true)
  }
  expect(sealedToolAllowed('shell', true)).toBe(false)
})

let t: TestDatabase, db: Db, end: () => Promise<void>
beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'A', ownerId: 'u1' })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Lan' })
  await db.insert(schema.thread).values([
    { id: 'tm', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u1', kind: 'sealed' },
    { id: 'tb', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u1' },
  ])
})
afterAll(async () => { await end(); await t?.drop() })

const msg = (tool: string) => ({ callId: 'c1', tool })
const denied = { type: 'computer.result', callId: 'c1', ok: false, text: `[DENIED] ${SEALED_TOOL_DENIED}` }

test('định tuyến: phiên không phải <bot>+<thread> đi ngay; chat thường tra một lần rồi đi ngay; chat mật bị chặn lời gọi ngoài danh sách', async () => {
  const screen = createSealedScreen(db)
  for (const s of [privateSession('b1'), groupSession('b1', 'g'), guestSession('b1', 'k')]) expect(screen(s, msg('shell'))).toBeUndefined()
  expect(await screen(personSession('b1', 'tb'), msg('shell'))).toBeNull()
  expect(screen(personSession('b1', 'tb'), msg('shell'))).toBeUndefined()
  expect(await screen(personSession('b1', 'tm'), msg('shell'))).toEqual(denied)
  expect(await screen(personSession('b1', 'tm'), msg('connectors.use'))).toEqual(denied)
  expect(await screen(personSession('b1', 'tm'), msg('kb.search'))).toBeNull()
  expect(await createSealedScreen(db, true)(personSession('b1', 'tm'), msg('connectors.use'))).toBeNull()
})

test('thread không còn hay tra lỗi: từ chối cả lời gọi trong danh sách; approval.check trả quyết định deny', async () => {
  const screen = createSealedScreen(db)
  expect(await screen(personSession('b1', 'gone'), msg('kb.search'))).toEqual(denied)
  expect(await screen(personSession('b1', 'gone'), msg('approval.check'))).toEqual({ type: 'computer.result', callId: 'c1', ok: true, text: JSON.stringify({ verdict: 'deny', reason: SEALED_TOOL_DENIED }) })
  // Chat mật bị xoá sau khi đã được tra: vẫn từ chối, không dùng kết quả nhớ.
  expect(await screen(personSession('b1', 'tm'), msg('kb.search'))).toBeNull()
  await db.delete(schema.thread).where(eq(schema.thread.id, 'tm'))
  expect(await screen(personSession('b1', 'tm'), msg('kb.search'))).toEqual(denied)
})
