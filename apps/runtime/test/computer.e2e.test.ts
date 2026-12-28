import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createHash, randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, startMockGateway, type MockGateway, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, openFile, saveFile, CHAT_FILE_BYTES, runMigrations, schema, seal, type Db } from '@aris/db'
import { startRuntime, type Runtime } from '../src/index.ts'
import { handBin } from './hand-bin.ts'
import { privateSession } from '../src/session-key.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, rt: Runtime, mock: MockGateway

async function waitRun(id: string, status: string, ms = 60_000) {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    const [r] = await db.select().from(schema.run).where(eq(schema.run.id, id))
    if (r?.status === status) return r
    await new Promise((x) => setTimeout(x, 200))
  }
  throw new Error(`run ${id} không đạt ${status}`)
}
const toolText = () => JSON.stringify(mock.requests.at(-1)?.messages.filter((m) => m.role === 'tool').at(-1)?.content ?? '')

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  mock = await startMockGateway({ chunkDelayMs: 5 })
  mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText === 'tạo file', reply: { toolCall: { name: 'shell', args: { command: 'echo "xin chào" > chao.txt && cat chao.txt' } } } })
  mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText === 'ngủ dài', reply: { toolCall: { name: 'shell', args: { command: 'touch dang-ngu && sleep 30' } } } })
  mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText === 'gửi báo cáo', reply: { toolCall: { name: 'attach_file', args: { path: 'bao-cao.txt' } } } })
  mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText === 'gửi slide', reply: { toolCall: { name: 'attach_file', args: { path: 'bai.pptx' } } } })
  for (const [text, path] of [['gửi tệp lớn', 'lon.bin'], ['gửi tệp quá lớn', 'qua-lon.bin']]) mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText === text, reply: { toolCall: { name: 'attach_file', args: { path: path! } } } })
  mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText === 'sửa file', reply: { toolCall: { name: 'edit_file', args: { path: 'chao.txt', old_string: 'xin chào', new_string: 'tạm biệt' } } } })
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.modelCredential).values({ id: 'c1', orgId: 'o1', ownerId: 'u1', label: 'Mock', baseUrl: mock.url, apiKey: seal(master, 'sk', 'model_credential:c1'), models: ['mock-a'] })
  // Test máy tính, không test duyệt: bot không hỏi.
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris', modelProvider: 'c1', modelId: 'mock-a', approvalMode: 'never' })
  await db.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1' })
  rt = await startRuntime({
    db, master, dataDir: mkdtempSync(join(tmpdir(), 'aris-rt-')), gatewayUrl: mock.url, internalSecret: 'bi-mat',
    computers: { provider: 'process', handListen: '127.0.0.1:0', handBin: handBin() },
  })
})
afterAll(async () => { await rt?.close(); await mock?.close(); await end(); await t?.drop() })

const prompt = async (id: string, text: string) => {
  await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  await rt.supervisor.prompt({ botId: privateSession('b1'), runId: id, text, mode: 'followup' })
}

test('model chỉ thấy tool máy tính của aris, không còn bash/fs cục bộ', async () => {
  await prompt('k0', 'xin chào')
  await waitRun('k0', 'completed')
  const names = mock.requests.at(-1)!.toolNames
  expect(names).toEqual(expect.arrayContaining(['shell', 'list_files', 'read_file', 'write_file', 'edit_file', 'search_files', 'attach_file']))
  expect(names).not.toContain('bash')
})

test('shell chạy trong máy của space (khởi động lười), kết quả về model', async () => {
  await prompt('k1', 'tạo file')
  await waitRun('k1', 'completed')
  expect(toolText()).toContain('xin chào')
  const [comp] = await db.select().from(schema.computer).where(and(eq(schema.computer.spaceId, 's1'), eq(schema.computer.kind, 'team')))
  expect(comp.state).toBe('running')
  expect(readFileSync(join(rt.processProvider!.homeOf(comp.id), 'chao.txt'), 'utf8')).toBe('xin chào\n')
  expect(existsSync(join(process.cwd(), 'chao.txt'))).toBe(false)
})

test('edit_file thay đúng một chỗ', async () => {
  await prompt('k2', 'sửa file')
  await waitRun('k2', 'completed')
  const [comp] = await db.select().from(schema.computer).where(eq(schema.computer.spaceId, 's1'))
  expect(readFileSync(join(rt.processProvider!.homeOf(comp.id), 'chao.txt'), 'utf8')).toBe('tạm biệt\n')
})

test('attach_file gửi tệp trong máy vào chat thành tin bot có khối file', async () => {
  await rt.computers.call('b1', 'fs.write', { path: 'bao-cao.txt', content: 'Đơn trễ: 3', encoding: 'utf8' }, 5000)
  await prompt('k3', 'gửi báo cáo')
  await waitRun('k3', 'completed')
  const files = await db.select().from(schema.file).where(eq(schema.file.botId, 'b1'))
  expect(files.map((f) => f.name)).toContain('bao-cao.txt')
  const msgs = await db.select().from(schema.message).where(and(eq(schema.message.runId, 'k3'), eq(schema.message.role, 'bot')))
  expect(msgs.length).toBeGreaterThanOrEqual(1)
})

test('attach_file gửi .pptx với MIME PowerPoint', async () => {
  await rt.computers.call('b1', 'fs.write', { path: 'bai.pptx', content: 'PK', encoding: 'utf8' }, 5000)
  await prompt('k3p', 'gửi slide')
  await waitRun('k3p', 'completed')
  const files = await db.select().from(schema.file).where(and(eq(schema.file.botId, 'b1'), eq(schema.file.name, 'bai.pptx')))
  expect(files[0]?.mime).toBe('application/vnd.openxmlformats-officedocument.presentationml.presentation')
})

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')
const homeB1 = async () => { const [c] = await db.select().from(schema.computer).where(eq(schema.computer.spaceId, 's1')); return rt.processProvider!.homeOf(c!.id) }
const attached = (name: string) => db.select().from(schema.file).where(and(eq(schema.file.botId, 'b1'), eq(schema.file.name, name)))

test('attach_file 50 MB khớp sha256, đi theo mảnh, không khung nào tới 2 MB; 50 MB + 1 bị từ chối', async () => {
  const data = randomBytes(CHAT_FILE_BYTES)
  writeFileSync(join(await homeB1(), 'lon.bin'), data)
  const spy = vi.spyOn(rt.computerHub, 'call')
  await prompt('k5', 'gửi tệp lớn')
  await waitRun('k5', 'completed')
  expect(spy.mock.calls.filter((c) => c[1] === 'fs.read')).toHaveLength(50)
  spy.mockRestore()
  const [f] = await attached('lon.bin')
  const open = await openFile((fn) => db.transaction(fn), master, f!.id)
  const got: Buffer[] = []
  for await (const c of open!.read()) got.push(c)
  expect(sha(Buffer.concat(got))).toBe(sha(data))
  writeFileSync(join(await homeB1(), 'qua-lon.bin'), Buffer.alloc(CHAT_FILE_BYTES + 1))
  await prompt('k6', 'gửi tệp quá lớn')
  await waitRun('k6', 'completed')
  expect(toolText()).toContain('TOO_LARGE')
  expect(await attached('qua-lon.bin')).toEqual([])
}, 120_000)

test('Dừng giữa lúc đọc tệp: không để lại tệp hay mảnh nào', async () => {
  writeFileSync(join(await homeB1(), 'dung.bin'), randomBytes(5 * 1024 * 1024))
  mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText === 'gửi rồi dừng', reply: { toolCall: { name: 'attach_file', args: { path: 'dung.bin' } } } })
  const real = rt.computerHub.call.bind(rt.computerHub)
  let reads = 0
  const spy = vi.spyOn(rt.computerHub, 'call').mockImplementation(async (...a: Parameters<typeof real>) => {
    if (a[1] === 'fs.read' && ++reads === 3) await rt.supervisor.cancel(privateSession('b1'), { stop: true })
    return real(...a) as never
  })
  try {
    await prompt('k7', 'gửi rồi dừng')
    await vi.waitFor(async () => expect(reads).toBeGreaterThanOrEqual(3), { timeout: 30_000, interval: 100 })
    await vi.waitFor(async () => expect(await attached('dung.bin')).toEqual([]), { timeout: 15_000, interval: 100 })
    await new Promise((x) => setTimeout(x, 1000))
    expect(reads).toBeLessThan(5)
    expect(await attached('dung.bin')).toEqual([])
  } finally { spy.mockRestore() }
}, 60_000)

test('tệp 11 MB ghi vào máy theo mảnh qua hand thật, khớp sha256', async () => {
  const data = randomBytes(11 * 1024 * 1024 + 7)
  const meta = await saveFile((fn) => db.transaction(fn), master, { botId: 'b1', name: 'to.bin', mime: 'application/octet-stream', size: data.length, createdBy: 'u1', maxBytes: CHAT_FILE_BYTES }, (async function* () { yield data })())
  const sup = rt.supervisor as unknown as { saveUploads(botId: string, files: Array<{ id: string; name: string }>): Promise<{ paths: string[]; failed: string[] }> }
  const up = await sup.saveUploads('b1', [{ id: meta.id, name: meta.name }])
  expect(up.failed).toEqual([])
  expect(sha(readFileSync(join(await homeB1(), up.paths[0]!)))).toBe(sha(data))
}, 60_000)

test('máy chết giữa lệnh: bot nhận [MACHINE_LOST] và lượt chạy vẫn kết thúc', async () => {
  await prompt('k4', 'ngủ dài')
  const [comp] = await db.select().from(schema.computer).where(eq(schema.computer.spaceId, 's1'))
  // Chờ tới khi lệnh đã thật sự chạy trong máy (tệp đánh dấu xuất hiện) rồi mới giết máy.
  const mark = join(rt.processProvider!.homeOf(comp.id), 'dang-ngu')
  for (let i = 0; i < 150 && !existsSync(mark); i++) await new Promise((x) => setTimeout(x, 100))
  expect(existsSync(mark)).toBe(true)
  process.kill(rt.processProvider!.pidOf(comp.id)!, 'SIGKILL')
  const t0 = Date.now()
  await waitRun('k4', 'completed', 30_000)
  expect(Date.now() - t0).toBeLessThan(20_000)
  expect(toolText()).toContain('MACHINE_LOST')
})
