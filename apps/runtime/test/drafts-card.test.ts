import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { appendMessage, createDb, listMessages, newWrappedSpaceKey, runMigrations, schema, type Db } from '@aris/db'
import { DRAFT_LIMITS } from '@aris/contracts'
import { handleDraftsCall, isDraftsCall } from '../src/drafts-card.ts'
import { Projector } from '../src/projector.ts'
// @ts-expect-error bridge là JS thuần chạy trong dsh
import { CHILD_TOOLS, DRAFT_TOOLS } from '../bridge/index.js'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, projector: Projector

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  projector = new Projector(db, master, { dataDir: '/tmp' } as never)
  await db.insert(schema.user).values({ id: 'lan', name: 'Lan', email: 'lan@anphat.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'An Phát', slug: 'an-phat' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Kế toán', ownerId: 'lan' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'lan', name: 'Tín' })
  await db.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1', kind: 'bot', userId: 'lan' } as never)
  await db.insert(schema.run).values({ id: 'r1', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', userId: 'lan', status: 'running', trigger: 'user' } as never)
  await db.transaction((tx) => appendMessage(tx, master, { threadId: 'th1', role: 'user', blocks: [{ type: 'text', text: 'Viết email' }], authorId: 'lan', runId: 'r1' } as never))
})
afterAll(async () => { await end(); await t?.drop() })

const d = (redact?: (t: string) => string) => ({ db, projector, ...(redact ? { redact: async () => redact } : {}) })
const cards = async () => (await db.transaction((tx) => listMessages(tx, master, { threadId: 'th1', limit: 50 })))
  .flatMap((m) => m.blocks.flatMap((b) => (b.type === 'card' && b.card.kind === 'drafts' ? [b.card] : [])))
const two = [{ label: 'Trang trọng', subject: 'Chào anh', body: 'Kính gửi anh.' }, { label: 'Thân mật', subject: 'Hi anh', body: 'Chào anh nhé.' }]

test('isDraftsCall', () => { expect(isDraftsCall('drafts.post')).toBe(true); expect(isDraftsCall('plot.render')).toBe(false) })

test('hợp lệ: đăng thẻ drafts chosen null, trả câu chờ', async () => {
  const before = (await cards()).length
  const r = await handleDraftsCall(d(), 'space:s1', { botId: 'b1', runId: 'r1', session: 'b1', args: { type: 'email', variants: two } } as never)
  expect(r).toEqual({ ok: true, text: 'Shown 2 versions to the user. Wait for their pick.' })
  const all = await cards()
  expect(all).toHaveLength(before + 1)
  expect(all.at(-1)).toMatchObject({ kind: 'drafts', type: 'email', chosen: null, edited: {}, variants: two })
  expect(typeof all.at(-1)!.id).toBe('string')
})

test('1 bản: DRAFTS_BAD_INPUT, không đăng', async () => {
  const before = (await cards()).length
  const r = await handleDraftsCall(d(), 'space:s1', { botId: 'b1', runId: 'r1', args: { type: 'email', variants: [two[0]] } })
  expect(r.ok).toBe(false); expect(r.text).toMatch(/^\[DRAFTS_BAD_INPUT\] /)
  expect(await cards()).toHaveLength(before)
})

test('body chứa khoá: bị che trong mọi chuỗi', async () => {
  const redact = (s: string) => s.replaceAll('sk-SECRET', '[đã che]')
  const r = await handleDraftsCall(d(redact), 'space:s1', { botId: 'b1', runId: 'r1', args: { type: 'email', title: 'sk-SECRET', to: 'a@b.vn', variants: [{ label: 'A', subject: 'sk-SECRET', body: 'Khoá sk-SECRET đây' }, { label: 'B', body: 'ok' }] } })
  expect(r.ok).toBe(true)
  const c = (await cards()).at(-1)!
  expect(JSON.stringify(c)).not.toContain('sk-SECRET')
  expect(c).toMatchObject({ title: '[đã che]', variants: [{ subject: '[đã che]', body: 'Khoá [đã che] đây' }, {}] })
})

test('che xong làm trống/vượt trần thì không đăng', async () => {
  const before = (await cards()).length
  const r = await handleDraftsCall(d(() => ''), 'space:s1', { botId: 'b1', runId: 'r1', args: { type: 'post', variants: [{ label: 'A', body: 'x' }, { label: 'B', body: 'y' }] } })
  expect(r.ok).toBe(false); expect(r.text).toMatch(/^\[DRAFTS_BAD_INPUT\] /)
  expect(await cards()).toHaveLength(before)
})

test('tool bridge: schema theo DRAFT_LIMITS, không có năm', () => {
  const [tool] = DRAFT_TOOLS as Array<{ name: string; call: string; description: string; parameters: { properties: Record<string, any>; required: string[]; additionalProperties: boolean } }>
  expect(tool).toMatchObject({ name: 'draft_variants', call: 'drafts.post' })
  const p = tool!.parameters
  expect(p.required).toEqual(['type', 'variants']); expect(p.additionalProperties).toBe(false)
  expect(p.properties.variants).toMatchObject({ minItems: DRAFT_LIMITS.min, maxItems: DRAFT_LIMITS.max })
  expect(p.properties.variants.items.properties.body.maxLength).toBe(DRAFT_LIMITS.body)
  expect(p.properties.variants.items.properties.label.maxLength).toBe(DRAFT_LIMITS.label)
  expect(JSON.stringify(DRAFT_TOOLS)).not.toContain('anyOf')
})

test('scope sai: DENIED, không ghi tin', async () => {
  const before = (await cards()).length
  const r = await handleDraftsCall(d(), 'space:khac', { botId: 'b1', runId: 'r1', args: { type: 'email', variants: two } })
  expect(r.ok).toBe(false); expect(r.text).toMatch(/^\[DENIED\] /)
  const r2 = await handleDraftsCall(d(), 'space:s1', { botId: 'khong-co', runId: 'r1', args: { type: 'email', variants: two } })
  expect(r2.ok).toBe(false); expect(r2.text).toMatch(/^\[DENIED\] /)
  expect(await cards()).toHaveLength(before)
})

test('postCard hoặc redact ném: trả [INTERNAL], không reject', async () => {
  const boom = { db, projector: { postCard: async () => { throw new Error('hỏng ghi') } } }
  await expect(handleDraftsCall(boom as never, 'space:s1', { botId: 'b1', runId: 'r1', args: { type: 'email', variants: two } })).resolves.toEqual({ ok: false, text: '[INTERNAL] hỏng ghi' })
  const bad = { db, projector, redact: async () => { throw new Error('không che được') } }
  await expect(handleDraftsCall(bad, 'space:s1', { botId: 'b1', runId: 'r1', args: { type: 'email', variants: two } })).resolves.toEqual({ ok: false, text: '[INTERNAL] không che được' })
})

test('draft_variants không vào CHILD_TOOLS', () => { expect((CHILD_TOOLS as Set<string>).has('draft_variants')).toBe(false) })

test('chỉ chat web riêng: lượt kênh, API, routine, nhóm, không rõ lượt đều bị từ chối, không đăng thẻ (I2)', async () => {
  await db.insert(schema.thread).values([{ id: 'thg', orgId: 'o1', spaceId: 's1', kind: 'group' }, { id: 'tha', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'lan', kind: 'api' }] as never)
  const mkRun = (id: string, threadId: string, trigger: string) => db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId, botId: 'b1', userId: 'lan', status: 'running', trigger } as never)
  await mkRun('rch', 'th1', 'user'); await mkRun('rrt', 'th1', 'routine'); await mkRun('rgr', 'thg', 'user'); await mkRun('rap', 'tha', 'user')
  await db.transaction((tx) => appendMessage(tx, master, { threadId: 'th1', role: 'user', blocks: [{ type: 'text', text: 'từ slack' }], authorId: 'lan', runId: 'rch', via: 'slack' } as never))
  const before = (await cards()).length
  for (const runId of ['rch', 'rrt', 'rgr', 'rap', undefined, 'khong-co']) {
    const r = await handleDraftsCall(d(), 'space:s1', { botId: 'b1', ...(runId ? { runId } : {}), args: { type: 'email', variants: two } })
    expect(r).toEqual({ ok: false, text: 'Không hiện được thẻ bản nháp ở đây. Hãy viết các bản ngay trong câu trả lời.' })
  }
  expect(await cards()).toHaveLength(before)
})
