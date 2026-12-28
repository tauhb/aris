import { mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, startMockGateway, type MockGateway, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, putFile, runMigrations, schema, seal, type Db } from '@aris/db'
import { startRuntime, type Runtime } from '../src/index.ts'
// @ts-expect-error bridge là JS thuần chạy trong dsh
import { STEER_CANCEL } from '../bridge/index.js'
import { privateSession } from '../src/session-key.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, rt: Runtime, mock: MockGateway, dataDir: string

/** Tệp session của dsh gồm nhiều frame zstd nối nhau; zlib của Node chỉ đọc frame đầu nên tách theo số magic. */
function zstdFrames(file: Buffer): string {
  const magic = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])
  const starts: number[] = []
  for (let i = file.indexOf(magic); i >= 0; i = file.indexOf(magic, i + 1)) starts.push(i)
  return starts.map((at, k) => zstdDecompressSync(file.subarray(at, starts[k + 1])).toString('utf8')).join('')
}
/** Sự kiện đã ghi bền trong mọi session của runner dưới thư mục dữ liệu. */
function sessionEvents(root: string, type: string): Array<{ type: string; data: Record<string, any> }> {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile() && f.name.endsWith('.jsonl.zstd'))
    .flatMap((f) => zstdFrames(readFileSync(join(f.parentPath, f.name))).split('\n').filter((l) => l.includes(`"${type}"`)).map((l) => JSON.parse(l)))
    .filter((e) => e.type === type)
}

async function waitRun(id: string, status: string, ms = 60_000) {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    const [r] = await db.select().from(schema.run).where(eq(schema.run.id, id))
    if (r?.status === status) return r
    await new Promise((x) => setTimeout(x, 200))
  }
  throw new Error(`run ${id} không đạt ${status}`)
}

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  mock = await startMockGateway({ chunkDelayMs: 20 })
  mock.script({ when: (r) => r.lastUserText === 'chậm', reply: { text: 'x'.repeat(400) } })
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.modelCredential).values({ id: 'c1', orgId: 'o1', ownerId: 'u1', label: 'Mock', baseUrl: mock.url, apiKey: seal(master, 'sk', 'model_credential:c1'), models: ['mock-a'], visionModels: ['mock-a'] })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris', modelProvider: 'c1', modelId: 'mock-a', instructions: 'Luôn xưng em với khách.' })
  await db.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1' })
  // Runner gọi thẳng mock (bỏ qua gateway của api): mock không kiểm tra model hay khoá.
  dataDir = mkdtempSync(join(tmpdir(), 'aris-rt-'))
  rt = await startRuntime({ db, master, dataDir, gatewayUrl: mock.url, internalSecret: 'bi-mat' })
})
afterAll(async () => { await rt?.close(); await mock?.close(); await end(); await t?.drop() })

test('prompt qua internal API → runner dsh thật chạy → run completed, có tin bot', async () => {
  await db.insert(schema.run).values({ id: 'r1', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  const res = await fetch(`${rt.internalUrl}/internal/prompt`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-aris-internal': 'bi-mat' },
    body: JSON.stringify({ botId: 'b1', runId: 'r1', text: 'xin chào', mode: 'followup' }),
  })
  expect(res.status).toBe(202)
  await waitRun('r1', 'completed')
  const msgs = await db.select().from(schema.message).where(eq(schema.message.runId, 'r1'))
  expect(msgs).toHaveLength(1)
  expect(mock.requests.at(-1)?.model).toBe('c1/mock-a')
  expect(JSON.stringify(mock.requests.at(-1)?.messages[0])).toContain('Luôn xưng em với khách.')
})

test('internal API sai secret → 403', async () => {
  const res = await fetch(`${rt.internalUrl}/internal/cancel`, { method: 'POST', headers: { 'x-aris-internal': 'sai' }, body: '{}' })
  expect(res.status).toBe(403)
})

test('internal API chỉ nhận khoá phiên hợp lệ: khoá sai hay rỗng thì trả lỗi và không chạy lượt', async () => {
  await db.insert(schema.run).values({ id: 'r-khoa-xau', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  const prompt = vi.spyOn(rt.supervisor, 'prompt'), cancel = vi.spyOn(rt.supervisor, 'cancel')
  const post = (path: string, body: unknown) => fetch(`${rt.internalUrl}/internal/${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-aris-internal': 'bi-mat' }, body: JSON.stringify(body) })
  const before = mock.requests.length
  try {
    for (const botId of ['a~b~c', 'b1~', '~th1', '', null, 7]) {
      const p = await post('prompt', { botId, runId: 'r-khoa-xau', text: 'lượt-khoá-xấu', mode: 'followup' })
      expect(p.status, `prompt botId ${JSON.stringify(botId)}`).toBe(400)
      expect(await p.json()).toMatchObject({ code: 'BAD_PARAMS' })
      for (const stop of [false, true]) {
        const c = await post('cancel', { botId, ...(stop ? { stop: true } : {}) })
        expect(c.status, `cancel botId ${JSON.stringify(botId)} stop ${stop}`).toBe(400)
        expect(await c.json()).toMatchObject({ code: 'BAD_PARAMS' })
      }
    }
    // Thiếu hẳn botId cũng vậy.
    expect((await post('prompt', { runId: 'r-khoa-xau', text: 'x', mode: 'followup' })).status).toBe(400)
    expect((await post('cancel', {})).status).toBe(400)
    await new Promise((x) => setTimeout(x, 800)) // nếu lượt lỡ chạy thì model giả đã nhận request
    expect(prompt).not.toHaveBeenCalled()
    expect(cancel).not.toHaveBeenCalled()
    expect(mock.requests.length).toBe(before)
    const [r] = await db.select().from(schema.run).where(eq(schema.run.id, 'r-khoa-xau'))
    expect(r?.status).toBe('queued')
  } finally {
    prompt.mockRestore(); cancel.mockRestore()
    await db.delete(schema.run).where(eq(schema.run.id, 'r-khoa-xau'))
  }
})

test('runner bị kill → run đang chạy chuyển failed; prompt sau đó tự khởi động lại runner', async () => {
  await db.insert(schema.run).values({ id: 'r2', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  await rt.supervisor.prompt({ botId: privateSession('b1'), runId: 'r2', text: 'chậm', mode: 'followup' })
  await new Promise((x) => setTimeout(x, 1500))
  process.kill(rt.supervisor.runnerOf('s1')!.pid, 'SIGKILL')
  await waitRun('r2', 'failed', 20_000)
  await db.insert(schema.run).values({ id: 'r3', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  await rt.supervisor.prompt({ botId: privateSession('b1'), runId: 'r3', text: 'sau khi chết', mode: 'followup' })
  await waitRun('r3', 'completed')
})
test('persona: system prompt có tên bot; đổi tên thì phần đầu giữ tên cũ, lượt sau có tin nhắc mang tên mới', async () => {
  await db.insert(schema.run).values({ id: 'p1', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  await rt.supervisor.prompt({ botId: privateSession('b1'), runId: 'p1', text: 'em là ai', mode: 'followup' })
  await waitRun('p1', 'completed')
  const sys1 = JSON.stringify(mock.requests.at(-1)?.messages[0])
  expect(sys1).toContain('Bạn là Aris')
  expect(sys1).toContain('Luôn xưng em với khách.')

  await db.update(schema.bot).set({ name: 'Lan' }).where(eq(schema.bot.id, 'b1'))
  await rt.supervisor.botUpdated('b1')
  await db.insert(schema.run).values({ id: 'p2', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  await rt.supervisor.prompt({ botId: privateSession('b1'), runId: 'p2', text: 'em là ai', mode: 'followup' })
  await waitRun('p2', 'completed')
  // Ghim persona (NC2 mục C): phần đầu giữ nguyên từng byte để cache trúng, tên mới đi kèm lượt này dưới dạng tin nhắc ở đuôi.
  const after = mock.requests.at(-1)!
  const sys2 = JSON.stringify(after.messages[0])
  expect(sys2).toContain('Bạn là Aris')
  expect(sys2).not.toContain('Bạn là Lan')
  const reminder = after.messages.slice(1).map((m) => JSON.stringify(m.content)).find((x) => x.includes('Hướng dẫn của bạn đã đổi'))
  expect(reminder).toBeDefined()
  expect(reminder).toContain('Bạn là Lan')
  await db.update(schema.bot).set({ name: 'Aris' }).where(eq(schema.bot.id, 'b1'))
  await rt.supervisor.botUpdated('b1')
})

test('lái lượt khi đang stream chữ: cắt ngang, giữ phần đã viết, trả lời tin mới trong cùng run', async () => {
  await db.insert(schema.run).values({ id: 's1r', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  await rt.supervisor.prompt({ botId: privateSession('b1'), runId: 's1r', text: 'chậm', mode: 'followup' })
  const t0 = Date.now()
  while (Date.now() - t0 < 30_000) {
    const ev = await db.select().from(schema.event).where(and(eq(schema.event.runId, 's1r'), eq(schema.event.type, 'thread.progress')))
    if (ev.length) break
    await new Promise((x) => setTimeout(x, 100))
  }
  await rt.supervisor.prompt({ botId: privateSession('b1'), runId: 's1r', text: 'ngắn thôi', mode: 'steer' })
  await waitRun('s1r', 'completed')
  expect(Date.now() - t0).toBeLessThan(400 * 20)
  const bots = (await db.select().from(schema.message).where(and(eq(schema.message.runId, 's1r'), eq(schema.message.role, 'bot')))).sort((a, b) => a.seq - b.seq)
  expect(bots).toHaveLength(2)
  expect(mock.requests.at(-1)?.lastUserText.endsWith('ngắn thôi')).toBe(true)
  expect(mock.requests.at(-1)?.lastUserText.startsWith('(Câu trả lời trước của bạn đã dừng giữa chừng')).toBe(true)
  // Lý do huỷ được ghi bền trong session: phải đúng kiểu AgentCancelCause của dsh, ghi sai thì đọc lại session về sau không còn tin được.
  expect(sessionEvents(dataDir, 'turn/end').map((e) => e.data.reason)).toContainEqual({ kind: 'aborted', reason: STEER_CANCEL })
})

test('tệp đính kèm được ghi vào uploads/ trong máy của bot và bot nhận đường dẫn', async () => {
  const meta = await db.transaction((tx) => putFile(tx, master, { botId: 'b1', name: 'báo giá.txt', mime: 'text/plain', data: Buffer.from('1.280.000 đ'), createdBy: 'u1' }))
  await db.insert(schema.run).values({ id: 'f1', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  await rt.supervisor.prompt({ botId: privateSession('b1'), runId: 'f1', text: 'đọc giúp em', mode: 'followup', files: [{ id: meta.id, name: meta.name }] })
  await waitRun('f1', 'completed')
  const rel = `uploads/${meta.id.slice(0, 8)}-báo_giá.txt`
  expect(mock.requests.at(-1)?.lastUserText).toContain(rel)
  const [c] = await db.select().from(schema.computer).where(eq(schema.computer.spaceId, 's1'))
  expect(readFileSync(join(rt.processProvider!.homeOf(c.id), rel), 'utf8')).toBe('1.280.000 đ')
})

test('ảnh đính kèm đi thẳng vào tin cho model có thị giác', async () => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
  const meta = await db.transaction((tx) => putFile(tx, master, { botId: 'b1', name: 'chi-tay.png', mime: 'image/png', data: png, createdBy: 'u1' }))
  await db.insert(schema.run).values({ id: 'f2', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  await rt.supervisor.prompt({ botId: privateSession('b1'), runId: 'f2', text: 'xem chỗ anh chỉ', mode: 'followup', files: [{ id: meta.id, name: meta.name }] })
  await waitRun('f2', 'completed')
  const last = JSON.stringify(mock.requests.at(-1)?.messages.filter((m) => m.role === 'user').at(-1)?.content)
  expect(last).toContain('image_url')
})
