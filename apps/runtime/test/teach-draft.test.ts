import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, putFile, putSecret, readTeachDraft, recordComputerEvent, runMigrations, schema, seal, setBudget, writeRest, type Db } from '@aris/db'
import { draftPrompt, makeDraft, parseDraft, toMarkdown, type SkillDraft } from '../src/computers/teach-draft.ts'
import { Leases } from '../src/computers/lease.ts'
import { Teach, type RecordedStep } from '../src/computers/teach.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values({ id: 'u1', name: 'Minh Anh', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Nhóm', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.modelCredential).values({ id: 'cr1', orgId: 'o1', ownerId: 'u1', label: 'DS', baseUrl: 'http://model.test/v1', apiKey: seal(master, 'k-test', 'model_credential:cr1'), models: ['ds-chat'] })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris', modelProvider: 'cr1', modelId: 'ds-chat' })
  await db.insert(schema.computer).values({ id: 'c1', orgId: 'o1', spaceId: 's1' })
  await db.transaction((tx) => putSecret(tx, master, { spaceId: 's1', name: 'anphat/mat-khau', value: 'Bi-mat#2026', createdBy: 'u1' }))
})
afterAll(async () => { await end(); await t?.drop() })

const target = (role: string, name: string) => ({ role, name, label: name, placeholder: '', text: '', tag: role === 'button' ? 'button' : 'input', selector: '', index: 0 })
const STEPS: RecordedStep[] = [
  { t: 1, kind: 'input', url: 'https://anphat.test/', title: 'An Phát', target: target('textbox', 'Email'), value: 'minh@x.vn', secret: false },
  { t: 2, kind: 'input', url: 'https://anphat.test/', title: 'An Phát', target: target('textbox', 'Mật khẩu'), secret: true },
  { t: 3, kind: 'select', url: 'https://anphat.test/', title: 'An Phát', target: target('combobox', 'Tháng'), value: '10', secret: false, note: 'chọn tháng cần xem' },
  { t: 4, kind: 'click', url: 'https://anphat.test/', title: 'An Phát', target: target('button', 'Tra cứu'), secret: false },
]

const GOOD: SkillDraft = {
  name: 'xem-cong-no-an-phat', description: 'Dùng khi cần xem tổng công nợ An Phát của một tháng.',
  whenToUse: 'Người dùng hỏi công nợ An Phát theo tháng.',
  inputs: [{ key: 'email', label: 'Email đăng nhập', example: 'minh@x.vn' }, { key: 'thang', label: 'Tháng', example: '10' }],
  secrets: [{ label: 'Mật khẩu An Phát', how: 'fill_secret', secretName: 'anphat/mat-khau' }],
  steps: [
    { text: 'Gõ {{email}} vào ô Email', tool: 'browser_act', fromStep: 1 },
    { text: 'Điền mật khẩu bằng fill_secret anphat/mat-khau', tool: 'fill_secret', fromStep: 2 },
    { text: 'Chọn tháng {{thang}} ở ô Tháng', tool: 'browser_act', fromStep: 3 },
    { text: 'Bấm Tra cứu', tool: 'browser_act', fromStep: 4 },
  ],
  check: 'Trang hiện dòng Tổng của tháng đã chọn.', output: 'Số tổng công nợ.', approval: 'Không gửi hay thanh toán gì khi chưa hỏi người.', onError: 'Đăng nhập lỗi thì request_takeover.',
}

test('parseDraft bắt thiếu trường, tên không kebab-case, mô tả quá dài, nhận bản đúng', () => {
  expect(parseDraft(GOOD)).toEqual(GOOD)
  const { check: _c, ...noCheck } = GOOD
  expect(() => parseDraft(noCheck)).toThrow(/check/)
  expect(() => parseDraft({ ...GOOD, name: 'Xem Công Nợ' })).toThrow(/kebab-case/)
  expect(() => parseDraft({ ...GOOD, description: `Dùng khi ${'x'.repeat(300)}` })).toThrow(/300/)
  expect(() => parseDraft({ ...GOOD, description: 'Xem công nợ' })).toThrow(/Dùng khi/)
  expect(() => parseDraft({ ...GOOD, steps: [{ text: 'Gõ {{khong_co}}' }] })).toThrow(/khong_co/)
  expect(() => parseDraft('không phải object')).toThrow()
})

test('parseDraft từ chối bí mật lọt vào nháp hoặc bị coi là đầu vào', () => {
  const ctx = { steps: STEPS, secretValues: ['Bi-mat#2026'] }
  expect(parseDraft(GOOD, ctx)).toEqual(GOOD)
  expect(() => parseDraft({ ...GOOD, inputs: [...GOOD.inputs, { key: 'mk', label: 'Mật khẩu', example: 'Bi-mat#2026' }] }, ctx)).toThrow(/bí mật/)
  expect(() => parseDraft({ ...GOOD, inputs: [...GOOD.inputs, { key: 'mat_khau', label: 'Mật khẩu', example: 'abc' }] }, ctx)).toThrow(/secrets/)
  expect(() => parseDraft({ ...GOOD, secrets: [] }, ctx)).toThrow(/secrets/)
  expect(() => parseDraft({ ...GOOD, steps: GOOD.steps.map((s) => (s.fromStep === 2 ? { ...s, tool: 'browser_act' as const } : s)) }, ctx)).toThrow(/fill_secret/)
  // Giá trị bí mật nằm ở chỗ bất kỳ trong JSON cũng bị từ chối, thông điệp không lộ giá trị.
  try { parseDraft({ ...GOOD, output: 'Mật khẩu là Bi-mat#2026' }, ctx); expect.unreachable() } catch (e) { expect((e as Error).message).not.toContain('Bi-mat') }
})

test('toMarkdown ra đủ các mục', () => {
  const md = toMarkdown(GOOD)
  for (const h of ['Khi nào dùng', 'Đầu vào', 'Bí mật', 'Các bước', 'Kiểm tra', 'Đầu ra', 'Cần duyệt', 'Khi lỗi']) expect(md).toContain(`## ${h}`)
  expect(md).toContain('{{thang}}')
  expect(md).toContain('anphat/mat-khau')
})

test('draftPrompt đặt ghi chú cạnh bước, bước bí mật không có giá trị, tối đa 4 ảnh', () => {
  const msgs = draftPrompt(STEPS, Array.from({ length: 6 }, (_, i) => ({ step: i + 1, data: 'QUJD' })), ['anphat/mat-khau'])
  const text = JSON.stringify(msgs)
  const user = msgs.at(-1)!
  const body = Array.isArray(user.content) ? user.content.map((p) => (p.type === 'text' ? p.text : '')).join('\n') : user.content
  expect(body).toMatch(/3\. .*Tháng.*\n.*chọn tháng cần xem/)
  expect(body).toMatch(/2\. .*Mật khẩu.*bí mật/)
  expect(text).toContain('anphat/mat-khau')
  expect(text.match(/"type":"image_url"/g)?.length).toBe(4)
})

async function session(botId = 'b1', frames = false) {
  const [s] = await db.insert(schema.teachSession).values({ orgId: 'o1', spaceId: 's1', botId, computerId: 'c1', userId: 'u1', state: 'drafting' }).returning()
  for (const [i, st] of STEPS.entries()) {
    const { note, ...step } = st
    const frame = frames ? (await db.transaction((tx) => putFile(tx, master, { botId, name: `man-hinh-${i + 1}.jpg`, mime: 'image/jpeg', data: Buffer.from('ANH'), createdBy: null }))).id : undefined
    const { seq } = await db.transaction((tx) => recordComputerEvent(tx, master, { computerId: 'c1', botId, kind: 'teach.step', data: { sessionId: s.id, ...step }, frameFileId: frame }))
    if (note) await db.transaction((tx) => recordComputerEvent(tx, master, { computerId: 'c1', botId, kind: 'teach.note', data: { sessionId: s.id, text: note, stepSeq: seq } }))
  }
  return s.id
}

/** Model giả: trả lần lượt các câu trả lời, ghi lại body đã gửi. */
function fakeModel(replies: string[]) {
  const sent: Array<Record<string, unknown>> = []
  const fetch = (async (_url: string, init: { body: string }) => {
    sent.push(JSON.parse(init.body))
    const content = replies.shift() ?? '{}'
    return new Response(JSON.stringify({ choices: [{ message: { content } }], usage: { prompt_tokens: 10, completion_tokens: 2 } }), { status: 200 })
  }) as unknown as typeof globalThis.fetch
  return { sent, fetch }
}

test('model trả JSON hỏng lần đầu, đúng lần hai thì nhận bản nháp; lần sửa có kèm lỗi', async () => {
  const id = await session()
  const m = fakeModel(['đây không phải JSON', `\`\`\`json\n${JSON.stringify(GOOD)}\n\`\`\``])
  const before = await db.select().from(schema.usageRecord).where(eq(schema.usageRecord.kind, 'teach_draft'))
  const d = await makeDraft({ db, master, fetch: m.fetch }, 'b1', id)
  expect(d.name).toBe('xem-cong-no-an-phat')
  expect(m.sent).toHaveLength(2)
  expect(m.sent[0]).toMatchObject({ model: 'ds-chat', response_format: { type: 'json_object' } })
  expect(JSON.stringify(m.sent[1].messages)).toMatch(/chưa hợp lệ/)
  const after = await db.select().from(schema.usageRecord).where(eq(schema.usageRecord.kind, 'teach_draft'))
  expect(after.length - before.length).toBe(2)
  expect(after.at(-1)).toMatchObject({ botId: 'b1', runId: null, inputTokens: 10, outputTokens: 2 })
})

// Chuỗi model: b3 chạy cr1/ds-chat (có thị giác) rồi cr2/ds-b (không); b4 ngược lại.
async function chainBots() {
  if ((await db.select().from(schema.bot).where(eq(schema.bot.id, 'b3'))).length) return
  await db.update(schema.modelCredential).set({ visionModels: ['ds-chat'] }).where(eq(schema.modelCredential.id, 'cr1'))
  await db.insert(schema.modelCredential).values({ id: 'cr2', orgId: 'o1', ownerId: 'u1', label: 'DS2', baseUrl: 'http://model2.test/v1', apiKey: seal(master, 'k-test-2', 'model_credential:cr2'), models: ['ds-b'] })
  await db.insert(schema.bot).values({ id: 'b3', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Bin', modelProvider: 'cr1', modelId: 'ds-chat' })
  await db.insert(schema.bot).values({ id: 'b4', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Mai', modelProvider: 'cr2', modelId: 'ds-b' })
  await db.transaction(async (tx) => {
    await writeRest(tx, 'b3', 'o1', [{ credentialId: 'cr2', modelId: 'ds-b' }])
    await writeRest(tx, 'b4', 'o1', [{ credentialId: 'cr1', modelId: 'ds-chat' }])
  })
}
/** Model giả theo tên model: số là mã HTTP lỗi, 'net' là lỗi mạng, chuỗi là câu trả lời. */
function chainModels(script: Record<string, Array<number | 'net' | string>>) {
  const sent: Array<{ model: string; auth: string; prompt: string; json: boolean }> = []
  const left = Object.fromEntries(Object.entries(script).map(([k, v]) => [k, [...v]]))
  const fetch = (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    sent.push({ model: body.model, auth: String((init.headers as Record<string, string>).authorization), prompt: JSON.stringify(body.messages), json: !!body.response_format })
    const step = left[body.model]?.shift() ?? JSON.stringify(GOOD)
    if (step === 'net') throw new TypeError('fetch failed')
    if (typeof step === 'number') return new Response('{}', { status: step })
    return new Response(JSON.stringify({ choices: [{ message: { content: step } }], usage: { prompt_tokens: 10, completion_tokens: 2 } }), { status: 200 })
  }) as unknown as typeof globalThis.fetch
  return { sent, fetch, models: () => sent.map((x) => x.model) }
}

test('model đầu lỗi: sang model sau', async () => {
  await chainBots()
  const id = await session('b3')
  const m = chainModels({ 'ds-chat': [503] })
  const before = await db.select().from(schema.usageRecord).where(eq(schema.usageRecord.botId, 'b3'))
  expect((await makeDraft({ db, master, fetch: m.fetch }, 'b3', id)).name).toBe('xem-cong-no-an-phat')
  expect(m.models()).toEqual(['ds-chat', 'ds-b'])
  expect(m.sent.map((x) => x.auth)).toEqual(['Bearer k-test', 'Bearer k-test-2'])
  // Sổ ghi đúng model đã trả lời.
  const after = (await db.select().from(schema.usageRecord).where(eq(schema.usageRecord.botId, 'b3'))).slice(before.length)
  expect(after.map((r) => [r.kind, r.model])).toEqual([['teach_draft', 'cr2/ds-b']])
  // Lỗi mạng cũng sang model sau.
  const net = chainModels({ 'ds-chat': ['net'] })
  await makeDraft({ db, master, fetch: net.fetch }, 'b3', id)
  expect(net.models()).toEqual(['ds-chat', 'ds-b'])
  // JSON hỏng thì sửa ở đúng model đã trả lời, không quay lại model đầu đang lỗi.
  const sua = chainModels({ 'ds-chat': [503], 'ds-b': ['không phải JSON'] })
  await makeDraft({ db, master, fetch: sua.fetch }, 'b3', id)
  expect(sua.models()).toEqual(['ds-chat', 'ds-b', 'ds-b'])
  expect(sua.sent[2].prompt).toMatch(/chưa hợp lệ/)
  // Hết chuỗi thì báo lỗi của model cuối.
  const het = chainModels({ 'ds-chat': [503], 'ds-b': [429] })
  await expect(makeDraft({ db, master, fetch: het.fetch }, 'b3', id)).rejects.toThrow(/ds-b trả lỗi 429/)
  // 400 không chuyển: gọi lại không response_format, vẫn ở model đó.
  const bad = chainModels({ 'ds-chat': [400] })
  await makeDraft({ db, master, fetch: bad.fetch }, 'b3', id)
  expect(bad.models()).toEqual(['ds-chat', 'ds-chat'])
  expect(bad.sent.map((x) => x.json)).toEqual([true, false])
})

test('model sau không nhận ảnh: gửi prompt không kèm frame', async () => {
  await chainBots()
  const id = await session('b3', true)
  const m = chainModels({ 'ds-chat': [503] })
  await makeDraft({ db, master, fetch: m.fetch }, 'b3', id)
  expect(m.models()).toEqual(['ds-chat', 'ds-b'])
  expect(m.sent[0].prompt).toContain('image_url')
  expect(m.sent[1].prompt).not.toContain('image_url')
  expect(m.sent[1].prompt).toContain('Các thao tác người dùng đã làm mẫu')
  // Ngược lại: model đầu không nhận ảnh, model sau nhận thì chỉ model sau được gửi ảnh.
  const id4 = await session('b4', true)
  const r = chainModels({ 'ds-b': [500] })
  await makeDraft({ db, master, fetch: r.fetch }, 'b4', id4)
  expect(r.models()).toEqual(['ds-b', 'ds-chat'])
  expect(r.sent[0].prompt).not.toContain('image_url')
  expect(r.sent[1].prompt).toContain('image_url')
})

test('model nhét mật khẩu vào example hai lần thì bị từ chối', async () => {
  const id = await session()
  const bad = JSON.stringify({ ...GOOD, inputs: [...GOOD.inputs, { key: 'pw', label: 'Pass', example: 'Bi-mat#2026' }] })
  const m = fakeModel([bad, bad])
  await expect(makeDraft({ db, master, fetch: m.fetch }, 'b1', id)).rejects.toThrow(/bí mật/)
  // Lần sửa không gửi lại bản có bí mật.
  expect(JSON.stringify(m.sent[1].messages)).not.toContain('Bi-mat')
})

test('dừng dạy thì soạn nháp, lưu nháp mã hoá và thẻ chuyển "Bản nháp sẵn sàng"; lỗi thì state draft kèm error', async () => {
  const cards: Array<Record<string, unknown>> = []
  const manager = {
    forBot: async () => 'c1', computerIdOf: async () => 'c1', isExternal: async () => false,
    call: (async (_b: string, method: string) => (method === 'teach.drain' || method === 'teach.stop' ? { steps: [], dropped: 0 } : { jpeg: '', same: true })) as never,
  }
  const leases = new Leases({ db, master, manager, saveFrame: async () => null as never })
  const projector = { postCard: async (_b: string, _r: string | undefined, c: Record<string, unknown>) => { cards.push(c); return 'm1' }, updateCard: async (_m: string, c: Record<string, unknown>) => { cards.push(c) } }
  for (const [replies, ok] of [[[JSON.stringify(GOOD)], true], [['hỏng', 'vẫn hỏng'], false]] as const) {
    const m = fakeModel([...replies])
    const teach = new Teach({ db, master, manager, leases, projector, saveFrame: async () => null, drainMs: 0, draftFetch: m.fetch })
    const { sessionId } = await teach.start({ botId: 'b1', userId: 'u1' })
    // Bước ghi ở phiên này để soạn được nháp.
    for (const st of STEPS) {
      const { note: _n, ...step } = st
      await db.transaction((tx) => recordComputerEvent(tx, master, { computerId: 'c1', botId: 'b1', kind: 'teach.step', data: { sessionId, ...step } }))
    }
    await teach.stop({ sessionId, userId: 'u1' })
    await teach.whenDrafted(sessionId)
    const [row] = await db.select().from(schema.teachSession).where(eq(schema.teachSession.id, sessionId))
    expect(row.state).toBe('draft')
    if (ok) {
      expect(row.error).toBeNull()
      expect(row.draft).not.toContain('xem-cong-no')
      expect(await db.transaction((tx) => readTeachDraft(tx, master, { id: sessionId }))).toEqual(GOOD)
      expect(await teach.draftOf(sessionId)).toMatchObject({ state: 'draft', draft: GOOD, markdown: expect.stringContaining('## Các bước') })
      expect(cards.at(-1)).toMatchObject({ state: 'draft', label: 'Bản nháp sẵn sàng', name: GOOD.name })
    } else {
      expect(row.error).toMatch(/JSON/)
      expect(cards.at(-1)).toMatchObject({ state: 'draft', error: expect.stringMatching(/JSON/) })
    }
  }
  leases.stopAll()
})

test('phản hồi của model quá lớn thì không đọc hết: bản nháp báo lỗi', async () => {
  const id = await session()
  const fetch = (async () => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(GOOD) } }], pad: 'x'.repeat(5 * 1024 * 1024) }), { status: 200 })) as unknown as typeof globalThis.fetch
  await expect(makeDraft({ db, master, fetch }, 'b1', id)).rejects.toThrow()
})

test('cột model đầu trống mà chuỗi còn model: vẫn soạn được; không còn model nào thì báo lỗi', async () => {
  await chainBots()
  await db.insert(schema.bot).values({ id: 'b5', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Tin' })
  await db.transaction((tx) => writeRest(tx, 'b5', 'o1', [{ credentialId: 'cr2', modelId: 'ds-b' }]))
  const id = await session('b5')
  const m = chainModels({})
  expect((await makeDraft({ db, master, fetch: m.fetch }, 'b5', id)).name).toBe(GOOD.name)
  expect(m.sent.map((c) => c.model)).toEqual(['ds-b'])
  await db.transaction((tx) => writeRest(tx, 'b5', 'o1', []))
  await expect(makeDraft({ db, master, fetch: m.fetch }, 'b5', id)).rejects.toThrow('bot chưa có model nào dùng được')
})

/** NC15b: công ty có trần 1 USD và đã chi 2 USD trong tháng này. */
const month = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit' }).format(new Date()).slice(0, 7)
async function hitCap() {
  await setBudget(db, { orgId: 'o1', scope: 'org', monthlyUsd: 1, by: 'u1' })
  await db.insert(schema.spendMonth).values({ orgId: 'o1', month: month(), scope: 'org', scopeId: 'o1', usd: '2' })
}
async function liftCap() {
  await db.delete(schema.spendMonth).where(eq(schema.spendMonth.orgId, 'o1'))
  await db.delete(schema.budget).where(eq(schema.budget.orgId, 'o1'))
}

test('NC15b: chạm trần chi tiêu thì không gọi model soạn nháp, báo lỗi như khi mọi model hỏng', async () => {
  const id = await session()
  await hitCap()
  try {
    const m = fakeModel([JSON.stringify(GOOD)])
    await expect(makeDraft({ db, master, fetch: m.fetch }, 'b1', id)).rejects.toThrow(/trần/)
    expect(m.sent).toHaveLength(0)
  } finally { await liftCap() }
})
