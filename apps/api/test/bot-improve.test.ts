// NC20: RPC vòng Cải thiện bot: start, get, test, retry, discard, móc áp nháp.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { eq } from 'drizzle-orm'
import { appendMessage, ensureBotThread, finishTestRun, saveImproveAnalysis, saveTestResult, schema } from '@aris/db'
import type { ImproveResult } from '@aris/contracts'
import { rpcClient, runtimeCalls, seedCredential, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi
let a: ReturnType<typeof rpcClient>, c: ReturnType<typeof rpcClient>
let aId: string, orgId: string, spaceId: string
const master = () => api.deps.env.masterKey
const sys = () => api.deps.systemDb
let n = 0
const mkBot = async () => (await a.bots.create({ spaceId, name: `Bot ${++n}`, mascot: 'lam' })).id
const result = (): ImproveResult => ({
  diagnosis: [{ id: 'd1', title: 'Thiếu chính sách', explain: 'Bot không biết hoàn tiền', cause: 'instructions', evidence: [] }],
  changes: [{ id: 'c1', target: { kind: 'instructions' }, after: 'Nêu chính sách hoàn tiền', reason: 'Thêm chính sách', fixes: ['d1'] }],
})
const empty = { down: [], up: [], failed: [], gaps: [] }
/** Gieo phiên ready (như runtime đã phân tích xong). */
async function seedReady(botId: string, res: ImproveResult = result(), inputs: Parameters<typeof saveImproveAnalysis>[2]['inputs'] = empty) {
  const { id } = await a.bots.improve.start({ botId })
  expect(await saveImproveAnalysis(sys(), master(), { id, inputs, result: res, costMicros: 10 })).toBe(true)
  return id
}
const addCase = (botId: string) => a.bots.tests.create({ botId, input: { message: 'Hoàn tiền thế nào?', mustInclude: ['hoàn'], mustExclude: [], rubric: '' } })
const setHelper = (ref: string | null) => sys().insert(schema.orgPolicy).values({ orgId, helperModel: ref }).onConflictDoUpdate({ target: schema.orgPolicy.orgId, set: { helperModel: ref } })

beforeAll(async () => {
  api = await startTestApi()
  a = rpcClient(api, await api.signUp('a@anphat.vn', 'Minh Anh'))
  const me = await a.me.get(); aId = me.user.id; orgId = me.org.id
  spaceId = (await a.spaces.create({ name: 'Phòng CSKH' })).id
  await seedCredential(api, { id: 'c1', orgId, ownerId: aId, models: ['mock-a'] })
  await a.members.invite({ email: 'c@anphat.vn', role: 'member' })
  c = rpcClient(api, await api.signUp('c@anphat.vn', 'Bảo'))
  await sys().insert(schema.spaceMember).values({ spaceId, userId: (await c.me.get()).user.id, orgId, role: 'member' })
})
afterAll(async () => { await api?.close() })

test('start: thiếu Model phụ BAD_REQUEST NO_HELPER; có thì gọi improve/start; lần hai CONFLICT OPEN_EXISTS', async () => {
  const botId = await mkBot()
  await expect(a.bots.improve.start({ botId })).rejects.toMatchObject({ code: 'BAD_REQUEST', data: { code: 'NO_HELPER' } })
  await setHelper('c1/mock-a')
  const { id } = await a.bots.improve.start({ botId })
  expect(runtimeCalls(api).filter(([k]) => k === 'internal improve/start').at(-1)![1]).toEqual({ id })
  await expect(a.bots.improve.start({ botId })).rejects.toMatchObject({ code: 'CONFLICT', data: { code: 'OPEN_EXISTS' } })
  expect(await a.bots.improve.get({ botId })).toMatchObject({ id, status: 'analyzing', helperReady: true, changes: [], inputs: { down: 0 } })
})

test('start: runtime lỗi thì phiên failed và lỗi được báo lên', async () => {
  const botId = await mkBot()
  const rt = api.deps.runtime as unknown as { internal: (p: string, b: unknown) => Promise<unknown> }
  const orig = rt.internal
  rt.internal = async (p, b) => { if (p === 'improve/start') throw new Error('runtime chết'); return orig.call(rt, p, b) }
  try {
    await expect(a.bots.improve.start({ botId })).rejects.toMatchObject({ code: 'INTERNAL_SERVER_ERROR' })
  } finally { rt.internal = orig }
  expect(await a.bots.improve.get({ botId })).toMatchObject({ status: 'failed', error: 'runtime chết' })
  await a.bots.improve.start({ botId }) // phiên failed không còn chiếm chỗ
})

test('test: tạo nháp proposal có chỉ dẫn mới + chạy bộ câu thử; nháp manual sẵn → CONFLICT DRAFT_EXISTS', async () => {
  const botId = await mkBot()
  await a.bots.update({ id: botId, patch: { instructions: 'Chỉ dẫn cũ' } })
  await addCase(botId)
  const id = await seedReady(botId)
  const v = await a.bots.improve.get({ botId })
  expect(v).toMatchObject({ status: 'ready', caseCount: 1, changes: [{ id: 'c1', before: 'Chỉ dẫn cũ', targetName: 'Chỉ dẫn cho Agent' }] })
  await a.bots.draft.create({ botId })
  await expect(a.bots.improve.test({ botId, id, selection: [{ changeId: 'c1', after: 'Mới' }] })).rejects.toMatchObject({ code: 'CONFLICT', data: { code: 'DRAFT_EXISTS' } })
  await a.bots.draft.discard({ botId })
  await expect(a.bots.improve.test({ botId, id, selection: [{ changeId: 'zz', after: 'x' }] })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await expect(a.bots.improve.test({ botId, id, selection: [{ changeId: 'c1', after: '  ' }] })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await expect(c.bots.improve.test({ botId, id, selection: [{ changeId: 'c1', after: 'x' }] })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  const { testRunId } = await a.bots.improve.test({ botId, id, selection: [{ changeId: 'c1', after: 'Chỉ dẫn mới' }] })
  expect(testRunId).toEqual(expect.any(String))
  expect(runtimeCalls(api).filter(([k]) => k === 'internal bot-tests/start').at(-1)![1]).toEqual({ runId: testRunId })
  expect(await a.bots.draft.get({ botId })).toMatchObject({ source: 'proposal', spec: { instructions: 'Chỉ dẫn mới' }, note: 'Cải thiện bot lần 1' })
  expect(await a.bots.improve.get({ botId })).toMatchObject({ status: 'testing', testRunId, selection: [{ changeId: 'c1', after: 'Chỉ dẫn mới' }], verdict: null })
})

test('test: chữ chứa bí mật bị từ chối', async () => {
  const botId = await mkBot()
  const id = await seedReady(botId)
  const rt = api.deps.runtime as unknown as { internal: (p: string, b: unknown) => Promise<unknown> }
  const orig = rt.internal
  rt.internal = async (p, b) => (p === 'bots/check-secret' ? { ok: false } : orig.call(rt, p, b))
  try {
    await expect(a.bots.improve.test({ botId, id, selection: [{ changeId: 'c1', after: 'khoá sk-123' }] })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  } finally { rt.internal = orig }
  expect(await a.bots.draft.get({ botId })).toBeNull()
})

test('test: không có câu thử → testRunId null, phiên tested', async () => {
  const botId = await mkBot()
  const id = await seedReady(botId)
  expect(await a.bots.improve.test({ botId, id, selection: [{ changeId: 'c1', after: 'Mới' }] })).toEqual({ testRunId: null })
  expect(await a.bots.improve.get({ botId })).toMatchObject({ status: 'tested', testRunId: null, verdict: null, caseCount: 0 })
  // tested thì chọn lại và thử lại được.
  expect(await a.bots.improve.test({ botId, id, selection: [{ changeId: 'c1', after: 'Mới hơn' }] })).toEqual({ testRunId: null })
  expect(await a.bots.draft.get({ botId })).toMatchObject({ spec: { instructions: 'Mới hơn' } })
})

test('get: testing → tested khi run xong; verdict better; stale khi có bản panel mới', async () => {
  const botId = await mkBot()
  const cs = await addCase(botId)
  const id = await seedReady(botId)
  const { testRunId } = await a.bots.improve.test({ botId, id, selection: [{ changeId: 'c1', after: 'Mới' }] })
  expect((await a.bots.improve.get({ botId }))!.status).toBe('testing')
  await saveTestResult(sys(), master(), { runId: testRunId!, caseId: cs.id, side: 'candidate', passed: true, reply: 'hoàn tiền', reasons: [] })
  await saveTestResult(sys(), master(), { runId: testRunId!, caseId: cs.id, side: 'baseline', passed: false, reply: 'không', reasons: ['Thiếu "hoàn"'] })
  await finishTestRun(sys(), { runId: testRunId!, status: 'done' })
  expect(await a.bots.improve.get({ botId })).toMatchObject({ status: 'tested', verdict: 'better' })
  await a.bots.update({ id: botId, patch: { instructions: 'Sửa ở ngăn bot' } })
  expect(await a.bots.improve.get({ botId })).toMatchObject({ status: 'stale', verdict: null })
})

test('get: nhãn bằng chứng không mang nhận xét của khách; phiên cũ quá 7 ngày không hiện', async () => {
  const botId = await mkBot()
  const text = (t: string) => [{ type: 'text' as const, text: t }]
  const m = await sys().transaction(async (tx) => {
    const th = await ensureBotThread(tx, { botId, userId: aId })
    await appendMessage(tx, master(), { threadId: th.id, role: 'user', blocks: text('Hoàn tiền sao?'), authorId: aId })
    return appendMessage(tx, master(), { threadId: th.id, role: 'bot', blocks: text('Không biết') })
  })
  await sys().insert(schema.botRating).values({ id: 'r-ev', orgId, spaceId, botId, messageId: m.id, rater: `user:${aId}`, userId: aId, value: -1, comment: null, surface: 'web' })
  const id = await seedReady(botId, result(), {
    down: [{ id: 'r-ev', question: 'q', answer: 'a', comment: 'Bot dở quá, gọi 0909 123 456', surface: 'web', at: new Date() }], up: [], failed: [], gaps: [{ id: 'g1', title: 'Hoàn tiền', questionCount: 3, examples: [] }],
  })
  const v = (await a.bots.improve.get({ botId }))!
  expect(v.inputs).toMatchObject({ down: 1, withComment: 1, gaps: 1 })
  expect(v.evidence['r-ev']).toEqual({ kind: 'rating', value: -1, label: '👎 Minh Anh · Web' })
  expect(v.evidence['g1']).toEqual({ kind: 'gap', label: 'Lỗ hổng: Hoàn tiền' })
  expect(JSON.stringify(v.evidence)).not.toContain('0909')
  await a.bots.improve.discard({ botId, id })
  expect((await a.bots.improve.get({ botId }))!.status).toBe('discarded')
  await sys().update(schema.botImprovement).set({ createdAt: new Date(Date.now() - 8 * 86_400_000) }).where(eq(schema.botImprovement.id, id))
  expect(await a.bots.improve.get({ botId })).toBeNull()
})

test('áp nháp proposal → phiên applied, appliedVersion; áp nháp manual không đụng phiên', async () => {
  const botId = await mkBot()
  const id = await seedReady(botId)
  await a.bots.improve.test({ botId, id, selection: [{ changeId: 'c1', after: 'Đã áp' }] })
  const d = (await a.bots.draft.get({ botId }))!
  const r = await a.bots.draft.apply({ botId, expectLive: d.liveVersion, restoreSkills: [], acceptWiden: false })
  expect(await a.bots.improve.get({ botId })).toMatchObject({ id, status: 'applied', appliedVersion: r.version })
  expect((await a.bots.improve.history({ botId }))[0]).toMatchObject({ id, status: 'applied', appliedVersion: r.version, changeCount: 1 })

  const b2 = await mkBot()
  const id2 = await seedReady(b2)
  await a.bots.improve.test({ botId: b2, id: id2, selection: [{ changeId: 'c1', after: 'Thử' }] })
  await a.bots.draft.discard({ botId: b2 })
  const d2 = await a.bots.draft.create({ botId: b2 })
  await a.bots.draft.update({ botId: b2, patch: { instructions: 'Tự tay' } })
  await a.bots.draft.apply({ botId: b2, expectLive: d2.liveVersion, restoreSkills: [], acceptWiden: false })
  // Phiên vẫn tested; bản mới làm nó cũ chứ không thành applied.
  expect((await a.bots.improve.get({ botId: b2 }))!.status).toBe('stale')
})

test('áp nháp proposal khi bot đã đổi từ lúc phân tích: BAD_REQUEST BAD_STATE, nháp còn, bot giữ nguyên, phiên stale', async () => {
  const botId = await mkBot()
  const id = await seedReady(botId)
  await a.bots.improve.test({ botId, id, selection: [{ changeId: 'c1', after: 'Đề xuất' }] })
  await a.bots.update({ id: botId, patch: { instructions: 'Sửa ở ngăn bot' } })
  const d = (await a.bots.draft.get({ botId }))!
  const msg = 'Bot đã đổi từ khi phân tích. Phân tích lại để có đề xuất mới.'
  await expect(a.bots.draft.apply({ botId, expectLive: d.liveVersion, restoreSkills: [], acceptWiden: false }))
    .rejects.toMatchObject({ code: 'BAD_REQUEST', message: msg, data: { code: 'BAD_STATE' } })
  expect(await a.bots.draft.get({ botId })).toMatchObject({ source: 'proposal' })
  expect((await a.bots.versions.list({ botId })).live).toBe(d.liveVersion)
  expect(await a.bots.improve.get({ botId })).toMatchObject({ id, status: 'stale', appliedVersion: null })
  // Lần áp sau (phiên đã stale, không còn phiên mở) vẫn bị chặn.
  await expect(a.bots.draft.apply({ botId, expectLive: d.liveVersion, restoreSkills: [], acceptWiden: false }))
    .rejects.toMatchObject({ code: 'BAD_REQUEST', data: { code: 'BAD_STATE' } })
})

test('phiên đã bỏ mà còn nháp proposal: áp bị từ chối', async () => {
  const botId = await mkBot()
  const id = await seedReady(botId)
  await a.bots.improve.test({ botId, id, selection: [{ changeId: 'c1', after: 'Đề xuất' }] })
  await sys().update(schema.botImprovement).set({ status: 'discarded' }).where(eq(schema.botImprovement.id, id))
  const d = (await a.bots.draft.get({ botId }))!
  await expect(a.bots.draft.apply({ botId, expectLive: d.liveVersion, restoreSkills: [], acceptWiden: false }))
    .rejects.toMatchObject({ code: 'BAD_REQUEST', data: { code: 'BAD_STATE' } })
  expect(await a.bots.draft.get({ botId })).toMatchObject({ source: 'proposal' })
})

test('retry quá 3 lần BAD_REQUEST; discard bỏ nháp proposal', async () => {
  const botId = await mkBot()
  const id = await seedReady(botId)
  for (const k of [2, 3]) {
    expect(await a.bots.improve.retry({ botId, id, note: `lần ${k}` })).toEqual({ ok: true })
    expect(runtimeCalls(api).filter(([p]) => p === 'internal improve/start').at(-1)![1]).toEqual({ id })
    await saveImproveAnalysis(sys(), master(), { id, inputs: empty, result: result(), costMicros: 1 })
  }
  expect(await a.bots.improve.get({ botId })).toMatchObject({ attempt: 3, note: 'lần 3' })
  await expect(a.bots.improve.retry({ botId, id, note: 'x' })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Đã thử đủ 3 lần', data: { code: 'LIMIT' } })
  await a.bots.improve.test({ botId, id, selection: [{ changeId: 'c1', after: 'Mới' }] })
  expect(await a.bots.draft.get({ botId })).toMatchObject({ source: 'proposal' })
  await a.bots.improve.discard({ botId, id })
  expect(await a.bots.draft.get({ botId })).toBeNull()
  expect(runtimeCalls(api).some(([k]) => k === 'internal bot-tests/close-thread')).toBe(true)
  await expect(a.bots.improve.discard({ botId, id })).rejects.toMatchObject({ code: 'BAD_REQUEST', data: { code: 'BAD_STATE' } })
  // discard không đụng nháp tự tay.
  const b2 = await mkBot()
  const id2 = await seedReady(b2)
  await a.bots.draft.create({ botId: b2 })
  await a.bots.improve.discard({ botId: b2, id: id2 })
  expect(await a.bots.draft.get({ botId: b2 })).toMatchObject({ source: 'manual' })
})

test('thành viên không quản lý bot FORBIDDEN', async () => {
  const botId = await mkBot()
  const id = await seedReady(botId)
  await expect(c.bots.improve.start({ botId })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(c.bots.improve.get({ botId })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(c.bots.improve.retry({ botId, id, note: '' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(c.bots.improve.discard({ botId, id })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(c.bots.improve.history({ botId })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  // Phiên của bot khác không dùng được qua bot mình quản lý.
  const other = await mkBot()
  await expect(a.bots.improve.discard({ botId: other, id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('test: bot đã đổi từ khi phân tích → BAD_STATE, không tạo nháp', async () => {
  const botId = await mkBot()
  const id = await seedReady(botId)
  await a.bots.update({ id: botId, patch: { instructions: 'Sửa ở ngăn bot' } })
  await expect(a.bots.improve.test({ botId, id, selection: [{ changeId: 'c1', after: 'Mới' }] })).rejects.toMatchObject({ code: 'BAD_REQUEST', data: { code: 'BAD_STATE' } })
  expect(await a.bots.draft.get({ botId })).toBeNull()
  expect((await a.bots.improve.get({ botId }))!.status).toBe('stale')
})

test('test: setImproveTesting lỗi thì dừng run và bỏ nháp vừa tạo; verdict null khi run không done', async () => {
  const botId = await mkBot()
  const cs = await addCase(botId)
  const id = await seedReady(botId)
  // Phiên bị bỏ giữa chừng (lúc runtime start chạy) → setImproveTesting BAD_STATE.
  const rt = api.deps.runtime as unknown as { internal: (p: string, b: unknown) => Promise<unknown> }
  const orig = rt.internal
  rt.internal = async (p, b) => { if (p === 'bot-tests/start') await sys().update(schema.botImprovement).set({ status: 'discarded' }).where(eq(schema.botImprovement.id, id)); return orig.call(rt, p, b) }
  try {
    await expect(a.bots.improve.test({ botId, id, selection: [{ changeId: 'c1', after: 'Mới' }] })).rejects.toMatchObject({ code: 'BAD_REQUEST', data: { code: 'BAD_STATE' } })
  } finally { rt.internal = orig }
  expect(await a.bots.draft.get({ botId })).toBeNull()
  const [run] = await sys().select().from(schema.botTestRun).where(eq(schema.botTestRun.botId, botId))
  expect(run).toMatchObject({ status: 'stopped', stopReason: 'improve-aborted' })

  // verdict null khi run failed.
  const b2 = await mkBot(); await addCase(b2)
  const id2 = await seedReady(b2)
  const { testRunId } = await a.bots.improve.test({ botId: b2, id: id2, selection: [{ changeId: 'c1', after: 'Mới' }] })
  await finishTestRun(sys(), { runId: testRunId!, status: 'failed', stopReason: 'runtime' })
  expect(await a.bots.improve.get({ botId: b2 })).toMatchObject({ status: 'tested', verdict: null })
  void cs
})
