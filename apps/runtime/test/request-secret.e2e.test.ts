import { mkdtempSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, startMockGateway, type MockGateway, type RecordedRequest, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, runMigrations, schema, seal, useSecret, type Db } from '@aris/db'
import { startRuntime, type Runtime } from '../src/index.ts'
import { handBin } from './hand-bin.ts'
import { sessionText } from './helpers/session-text.ts'
import { privateSession } from '../src/session-key.ts'

const master = randomBytes(32)
const TMP = `TMP-${randomBytes(8).toString('hex')}`
const SAVED = `SAVED-${randomBytes(8).toString('hex')}`
let t: TestDatabase, db: Db, end: () => Promise<void>, rt: Runtime, mock: MockGateway, dataDir: string
const cards: Array<Record<string, any>> = []

async function waitRun(id: string, status: string, ms = 60_000) {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    const [r] = await db.select().from(schema.run).where(eq(schema.run.id, id))
    if (r?.status === status) return r
    await new Promise((x) => setTimeout(x, 100))
  }
  throw new Error(`run ${id} không đạt ${status}`)
}
const until = async (f: () => boolean, ms = 30_000) => {
  const t0 = Date.now()
  while (!f()) { if (Date.now() - t0 > ms) throw new Error('hết giờ chờ'); await new Promise((r) => setTimeout(r, 50)) }
}
const toolTexts = () => JSON.stringify(mock.requests.flatMap((r) => r.messages.filter((m) => m.role === 'tool').map((m) => m.content)))
const waiting = (from = 0) => cards.slice(from).find((c) => c.kind === 'secret-request' && c.state === 'waiting')
const lastState = (id: string) => cards.filter((c) => c.id === id).at(-1)
const prompt = async (id: string, text: string) => {
  await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  await rt.supervisor.prompt({ botId: privateSession('b1'), runId: id, text, mode: 'followup' })
}

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  mock = await startMockGateway()
  const said = (text: string) => (r: RecordedRequest) => r.lastRole === 'user' && r.lastUserText === text
  mock.script({ when: said('xin token tạm'), reply: { toolCall: { name: 'request_secret', args: { name: 'api/tam', kind: 'bearer', origins: ['https://api.vi-du.vn'], reason: 'gọi API đơn hàng' } } } })
  mock.script({ when: said('xin token lưu'), reply: { toolCall: { name: 'request_secret', args: { name: 'api/luu', kind: 'env', envName: 'API_KEY', reason: 'chạy script' } } } })
  mock.script({ when: said('xin cho thành viên'), reply: { toolCall: { name: 'request_secret', args: { name: 'api/tv', kind: 'text', reason: 'thử quyền' } } } })
  mock.script({ when: said('xin rồi bỏ'), reply: { toolCall: { name: 'request_secret', args: { name: 'api/bo', kind: 'text', reason: 'thử' } } } })
  await db.insert(schema.user).values([{ id: 'u1', name: 'U1', email: 'u1@x.vn' }, { id: 'u9', name: 'Lạ', email: 'u9@x.vn' }, { id: 'u8', name: 'Lan', email: 'u8@x.vn' }])
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' })
  await db.insert(schema.spaceMember).values({ spaceId: 's1', orgId: 'o1', userId: 'u8', role: 'member' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.modelCredential).values({ id: 'c1', orgId: 'o1', ownerId: 'u1', label: 'Mock', baseUrl: mock.url, apiKey: seal(master, 'sk', 'model_credential:c1'), models: ['mock-a'] })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris', modelProvider: 'c1', modelId: 'mock-a', approvalMode: 'never' })
  await db.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1' })
  dataDir = mkdtempSync(join(tmpdir(), 'aris-reqsec-'))
  rt = await startRuntime({ db, master, dataDir, gatewayUrl: mock.url, internalSecret: 'bi-mat', computers: { provider: 'process', handListen: '127.0.0.1:0', handBin: handBin() } })
  const post = rt.projector.postCard.bind(rt.projector), upd = rt.projector.updateCard.bind(rt.projector)
  vi.spyOn(rt.projector, 'postCard').mockImplementation(async (b, r, card) => { cards.push(card); return post(b, r, card) })
  vi.spyOn(rt.projector, 'updateCard').mockImplementation(async (m, card) => { cards.push(card); return upd(m, card) })
})
afterAll(async () => { await rt?.close(); await mock?.close(); await end(); await t?.drop() })

test('bí mật tạm: thẻ hiện origin, model nhận ok, bí mật chỉ sống trong lượt', async () => {
  await prompt('r1', 'xin token tạm')
  await until(() => !!waiting())
  const card = waiting()!
  expect(card).toMatchObject({ botId: 'b1', name: 'api/tam', secretKind: 'bearer', origins: ['https://api.vi-du.vn'], reason: 'gọi API đơn hàng' })
  await expect(rt.secretRequests.provide({ cardId: card.id, userId: 'u9', values: { value: TMP }, save: false })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(rt.secretRequests.provide({ cardId: card.id, userId: 'u1', values: { value: 'abc' }, save: false })).rejects.toMatchObject({ code: 'BAD_PARAMS' })
  // Trong lượt: dùng được và bộ che biết giá trị.
  const seen: Array<string | undefined> = []
  const endRun = rt.ephemeral.endRun.bind(rt.ephemeral)
  vi.spyOn(rt.ephemeral, 'endRun').mockImplementationOnce((runId) => { seen.push(rt.ephemeral.get(runId, 'api/tam')?.value); endRun(runId) })
  const res = await fetch(`${rt.internalUrl}/internal/secrets/provide`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-aris-internal': 'bi-mat' }, body: JSON.stringify({ cardId: card.id, userId: 'u1', values: { value: TMP }, save: false }) })
  expect(res.status).toBe(200)
  await waitRun('r1', 'completed')
  expect(seen).toEqual([TMP])
  expect(toolTexts()).toContain('saved\\":false')
  expect(lastState(card.id)).toMatchObject({ state: 'provided', saved: false })
  expect(rt.ephemeral.get('r1', 'api/tam')).toBeUndefined()
  const [row] = await db.select().from(schema.secret).where(eq(schema.secret.name, 'api/tam'))
  expect(row).toBeUndefined()
  expect(JSON.stringify(cards)).not.toContain(TMP)
})

test('bí mật tạm được che trong output khi còn trong lượt', async () => {
  rt.ephemeral.put('rx', 'b1', 's1', { id: 'tmp:x', name: 'tam/x', kind: 'text', value: 'EPHEMERAL-123', origins: [], botId: 'b1', headerName: null, envName: null, fields: null })
  expect((await rt.redactors.forBot('b1'))('a EPHEMERAL-123 b')).toBe('a [bí mật: tam/x] b')
  rt.ephemeral.endRun('rx')
  expect((await rt.redactors.forBot('b1'))('a EPHEMERAL-123 b')).toBe('a EPHEMERAL-123 b')
})

test('lưu vào Vault: có trong DB, mã hoá, gắn với bot', async () => {
  const from = cards.length
  await prompt('r2', 'xin token lưu')
  await until(() => !!waiting(from))
  const card = waiting(from)!
  expect(card).toMatchObject({ secretKind: 'env', envName: 'API_KEY' })
  await rt.secretRequests.provide({ cardId: card.id, userId: 'u1', values: { value: SAVED }, save: true })
  await waitRun('r2', 'completed')
  expect(toolTexts()).toContain('saved\\":true')
  const [row] = await db.select().from(schema.secret).where(eq(schema.secret.name, 'api/luu'))
  expect(row).toMatchObject({ kind: 'env', envName: 'API_KEY', botId: 'b1', createdBy: 'u1' })
  expect(Buffer.from(row.value).toString('latin1')).not.toContain(SAVED)
  const s = await db.transaction((tx) => useSecret(tx, master, { spaceId: 's1', botId: 'b1', name: 'api/luu' }))
  expect(s?.value).toBe(SAVED)
})

test('người dùng nhắn tin khác: thẻ cancelled, model được báo', async () => {
  const from = cards.length
  await prompt('r3', 'xin rồi bỏ')
  await until(() => !!waiting(from))
  const card = waiting(from)!
  await prompt('r4', 'thôi khỏi')
  await until(() => lastState(card.id)?.state === 'cancelled')
  await waitRun('r4', 'completed')
  expect(toolTexts()).toContain('nhắn tin khác')
})

test('thành viên thường không nhập, không từ chối được thẻ xin bí mật; chủ bot từ chối được', async () => {
  const from = cards.length
  await prompt('r5', 'xin cho thành viên')
  await until(() => !!waiting(from))
  const card = waiting(from)!
  await expect(rt.secretRequests.provide({ cardId: card.id, userId: 'u8', values: { value: TMP }, save: false })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(rt.secretRequests.decline({ cardId: card.id, userId: 'u8' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect(lastState(card.id)?.state).toBe('waiting')
  await rt.secretRequests.decline({ cardId: card.id, userId: 'u1' })
  await waitRun('r5', 'completed')
  expect(lastState(card.id)?.state).toBe('declined')
})

test('session log và lời gửi model không có giá trị bí mật', async () => {
  const ses = sessionText(join(dataDir, 'runners'))
  // Helper phải thấy được nội dung session thật, không chỉ khung đầu.
  expect(ses).toContain('xin token tạm')
  expect(ses).toContain('thôi khỏi')
  const all = ses + JSON.stringify(mock.requests)
  for (const v of [TMP, SAVED]) {
    expect(all).not.toContain(v)
    expect(all).not.toContain(Buffer.from(v).toString('base64').slice(0, 16))
  }
})
