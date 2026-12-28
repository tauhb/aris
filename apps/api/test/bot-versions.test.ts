// NC16: RPC phiên bản, so sánh, quay về, tải về, nháp, câu thử.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { eq } from 'drizzle-orm'
import { saveSkill, schema } from '@aris/db'
import { parseTeamFile } from '@aris/contracts'
import { rpcClient, runtimeCalls, seedCredential, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi
let a: ReturnType<typeof rpcClient>, b: ReturnType<typeof rpcClient>, c: ReturnType<typeof rpcClient>
let aId: string, orgId: string, spaceId: string, botId: string

beforeAll(async () => {
  api = await startTestApi()
  a = rpcClient(api, await api.signUp('a@anphat.vn', 'Minh Anh'))
  b = rpcClient(api, await api.signUp('b@khac.vn', 'Khác'))
  const me = await a.me.get(); aId = me.user.id; orgId = me.org.id
  spaceId = (await a.spaces.create({ name: 'Phòng Kế toán' })).id
  botId = (await a.bots.create({ spaceId, name: 'Kiểm Kho', mascot: 'lam' })).id
  await seedCredential(api, { id: 'c1', orgId, ownerId: aId, models: ['mock-a', 'mock-b'] })
  await a.members.invite({ email: 'c@anphat.vn', role: 'member' })
  c = rpcClient(api, await api.signUp('c@anphat.vn', 'Bảo'))
  await api.deps.systemDb.insert(schema.spaceMember).values({ spaceId, userId: (await c.me.get()).user.id, orgId, role: 'member' })
})
afterAll(async () => { await api?.close() })

test('list gọi ensure, compare trả văn bản và quyền', async () => {
  await a.approvals.setMode({ botId, mode: 'ask' })
  await a.bots.update({ id: botId, patch: { instructions: 'Bản A' } })
  await a.approvals.setMode({ botId, mode: 'never' })
  const l = await a.bots.versions.list({ botId })
  expect(l.items[0]!.changes).toEqual(['chế độ duyệt Hỏi → Không hỏi'])
  // Cờ nới quyền theo từng bản: Hỏi → Không hỏi nới; bản chỉ đổi chỉ dẫn thì không.
  expect(l.items[0]!.widens).toEqual(['approvalMode'])
  expect(l.items[1]!.widens).toEqual([])
  expect(l.items[0]!.by).toMatchObject({ kind: 'user', name: 'Minh Anh', me: true })
  expect(l.items[l.items.length - 1]).toMatchObject({ version: 1 })
  expect(l.hasMore).toBe(false)
  const cmp = await a.bots.versions.compare({ botId, a: l.items[1]!.version, b: 'live' })
  expect(cmp.permissions.find((r) => r.key === 'approvalMode')).toMatchObject({ widens: true })
  expect(cmp.b.text).toContain('### Chỉ dẫn\nBản A')
  expect(cmp.b.label).toBe('Đang dùng')
  expect(cmp.a.label).toContain(`Bản ${l.items[1]!.version} · Minh Anh`)
})

test('restore: nới quyền cần acceptWiden, conflict khi bản đổi, quyền control', async () => {
  await a.approvals.setMode({ botId, mode: 'ask' })
  await a.bots.update({ id: botId, patch: { fleetEnabled: true } })
  const wide = (await a.bots.versions.list({ botId })).items[0]!.version
  await a.bots.update({ id: botId, patch: { fleetEnabled: false } })
  const live = (await a.bots.versions.list({ botId })).live
  const prev = await a.bots.versions.preview({ botId, target: wide })
  expect(prev.widens).toEqual(['fleetEnabled'])
  expect(prev.live).toBe(live)
  await expect(c.bots.versions.restore({ botId, version: wide, expectLive: live, restoreSkills: [], acceptWiden: true })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(b.bots.versions.list({ botId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  // Thành viên xem được danh sách.
  expect((await c.bots.versions.list({ botId })).live).toBe(live)
  await expect(a.bots.versions.restore({ botId, version: wide, expectLive: live - 1, restoreSkills: [], acceptWiden: true })).rejects.toMatchObject({ code: 'CONFLICT' })
  await expect(a.bots.versions.restore({ botId, version: wide, expectLive: live, restoreSkills: [], acceptWiden: false })).rejects.toMatchObject({ code: 'BAD_REQUEST', data: { code: 'WIDEN_NOT_ACCEPTED' } })
  const r = await a.bots.versions.restore({ botId, version: wide, expectLive: live, restoreSkills: [], acceptWiden: true, note: 'quay về' })
  expect(r.version).toBe(live + 1)
  expect((await a.bots.versions.list({ botId })).items[0]).toMatchObject({ version: r.version, source: 'restore', restoredFrom: wide, note: 'quay về' })
  expect(runtimeCalls(api).some(([k]) => k === 'botUpdated')).toBe(true)
  await a.bots.update({ id: botId, patch: { fleetEnabled: false } })
})

test('quay về bản cũ giữ mức duyệt hiện tại của bot, cả hai chiều', async () => {
  const modeOf = async () => (await api.deps.systemDb.select().from(schema.bot).where(eq(schema.bot.id, botId)))[0]!.approvalMode
  for (const [old, now] of [['never', 'ask'], ['ask', 'never']] as const) {
    await a.approvals.setMode({ botId, mode: old })
    await a.bots.update({ id: botId, patch: { instructions: `Khi ${old}` } })
    const version = (await a.bots.versions.list({ botId })).live
    await a.approvals.setMode({ botId, mode: now })
    await a.bots.update({ id: botId, patch: { instructions: `Sau ${old}` } })
    const live = (await a.bots.versions.list({ botId })).live
    const prev = await a.bots.versions.preview({ botId, target: version })
    expect(prev.widens).toEqual([])
    expect(prev.permissions.find((r) => r.key === 'approvalMode')?.widens ?? false).toBe(false)
    await a.bots.versions.restore({ botId, version, expectLive: live, restoreSkills: [], acceptWiden: false })
    expect(await modeOf()).toBe(now)
  }
  await a.approvals.setMode({ botId, mode: 'ask' })
})

test('nháp: tạo, sửa (kiểm hợp lệ), áp dụng, bỏ', async () => {
  const d = await a.bots.draft.create({ botId })
  await expect(c.bots.draft.create({ botId })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(a.bots.draft.update({ botId, patch: { name: '' } })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await expect(a.bots.draft.update({ botId, patch: { name: 'everyone' } })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await expect(a.bots.draft.update({ botId, patch: { models: [{ credentialId: 'khong-co', modelId: 'x' }] } })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await expect(a.bots.draft.update({ botId, patch: { skills: [{ skillId: 'khong-co', name: 'x', description: '', contentHash: 'x' }] } })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await expect(a.bots.draft.update({ botId, patch: { connections: [{ connectorId: 'khong-co', connectionId: 'x', label: 'x' }] } })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await a.bots.draft.update({ botId, patch: { instructions: 'Từ nháp' } })
  expect(await a.bots.draft.get({ botId })).toMatchObject({ spec: { instructions: 'Từ nháp' } })
  const reset = await a.bots.draft.resetChat({ botId })
  expect(reset.testThreadId).not.toBe(d.testThreadId)
  const r = await a.bots.draft.apply({ botId, expectLive: d.liveVersion, restoreSkills: [], acceptWiden: false, note: 'thử' })
  expect((await a.bots.versions.list({ botId })).items[0]).toMatchObject({ version: r.version, source: 'draft', note: 'thử' })
  expect(await a.bots.draft.get({ botId })).toBeNull()
  expect(runtimeCalls(api).some(([k]) => k === 'internal bot-tests/close-thread')).toBe(true)

  await a.bots.draft.create({ botId })
  expect(await a.bots.draft.discard({ botId })).toEqual({ ok: true })
  expect(await a.bots.draft.get({ botId })).toBeNull()
})

test('nháp: skill của người khác và chữ chứa bí mật bị từ chối', async () => {
  // Skill cá nhân của người khác (không ở bảng chọn) không gắn được.
  const other = await api.deps.systemDb.transaction(async (tx) => saveSkill(tx, api.deps.env.masterKey, {
    spaceId, ownerUserId: (await c.me.get()).user.id, name: 'rieng-cua-c', description: 'd', body: 'b', source: 'user',
  } as never))
  const id = (other as { id: string }).id
  await a.bots.draft.create({ botId })
  await expect(a.bots.draft.update({ botId, patch: { skills: [{ skillId: id, name: 'x', description: '', contentHash: 'x' }] } })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  // Runtime báo có bí mật.
  const rt = api.deps.runtime as unknown as { internal: (p: string, b: unknown) => Promise<unknown> }
  const orig = rt.internal
  rt.internal = async (p, body) => (p === 'bots/check-secret' ? { ok: false } : orig.call(rt, p, body))
  await expect(a.bots.draft.update({ botId, patch: { instructions: 'khoá sk-123' } })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  rt.internal = async (p, body) => (p === 'bots/check-secret' ? undefined : orig.call(rt, p, body))
  await expect(a.bots.draft.update({ botId, patch: { instructions: 'chữ thường' } })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  rt.internal = async (p, body) => (p === 'bots/check-secret' ? { ok: true } : orig.call(rt, p, body))
  // Skill đè: tên, mô tả, thân đều bị giới hạn và quét bí mật.
  const sid = (await api.deps.systemDb.transaction((tx) => saveSkill(tx, api.deps.env.masterKey, { spaceId, ownerUserId: aId, name: 'de-thu', description: 'd', body: 'b', source: 'manual' }))).id
  await api.deps.systemDb.insert(schema.skillBot).values({ skillId: sid, botId, orgId, assignedBy: aId })
  await a.bots.draft.update({ botId, patch: { skills: [{ skillId: sid, name: 'de-thu', description: 'd', contentHash: 'x' }] } })
  for (const bad of [{ name: 'Tên Sai', description: 'd', body: 'b' }, { name: 'de-thu', description: 'd'.repeat(301), body: 'b' }, { name: 'de-thu', description: 'd', body: 'b'.repeat(20_001) }]) {
    await expect(a.bots.draft.update({ botId, patch: {}, skillOverrides: { [sid]: bad } })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  }
  rt.internal = async (p, body) => (p === 'bots/check-secret' ? { ok: (body as { values: string[] }).values.every((v) => v !== 'sk-tên') } : orig.call(rt, p, body))
  await expect(a.bots.draft.update({ botId, patch: {}, skillOverrides: { [sid]: { name: 'de-thu', description: 'd', body: 'sk-tên' } } })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  rt.internal = orig
  await api.deps.systemDb.delete(schema.skillBot).where(eq(schema.skillBot.skillId, sid))
  await a.bots.draft.discard({ botId })
})

test('nháp không đổi engine, agent, tự nhớ; chế độ duyệt không dưới mức tối thiểu của space', async () => {
  await a.bots.draft.create({ botId })
  for (const patch of [{ engine: 'agent' }, { agent: 'claude' }, { agentComputerId: 'x' }, { agentModel: 'm' }, { memoryReview: true }]) {
    await expect(a.bots.draft.update({ botId, patch: patch as never })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  }
  await api.deps.systemDb.insert(schema.spaceApprovalPolicy).values({ spaceId, orgId, minMode: 'ask' }).onConflictDoUpdate({ target: schema.spaceApprovalPolicy.spaceId, set: { minMode: 'ask' } })
  try {
    await expect(a.bots.draft.update({ botId, patch: { approvalMode: 'never' } })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
    await a.bots.draft.update({ botId, patch: { approvalMode: 'ask' } })
  } finally { await api.deps.systemDb.delete(schema.spaceApprovalPolicy).where(eq(schema.spaceApprovalPolicy.spaceId, spaceId)) }
  await a.bots.draft.discard({ botId })
})

test('áp nháp giữ cờ tự nhớ chủ bot vừa đổi ở ngăn bot', async () => {
  const d = await a.bots.draft.create({ botId })
  await a.bots.draft.update({ botId, patch: { instructions: 'Sau khi tắt tự nhớ' } })
  const before = (await api.deps.systemDb.select({ m: schema.bot.memoryReview }).from(schema.bot).where(eq(schema.bot.id, botId)))[0]!.m
  await a.memory.setReview({ botId, on: !before })
  const pv = await a.bots.versions.preview({ botId, target: 'draft' })
  expect(pv.changes).not.toContain('tự nhớ')
  expect(pv.skipped).toEqual([])
  const live = (await a.bots.versions.list({ botId })).live
  expect(live).toBeGreaterThan(d.liveVersion)
  await a.bots.draft.apply({ botId, expectLive: live, restoreSkills: [], acceptWiden: false, note: '' })
  const [row] = await api.deps.systemDb.select({ m: schema.bot.memoryReview, i: schema.bot.instructions }).from(schema.bot).where(eq(schema.bot.id, botId))
  expect(row).toEqual({ m: !before, i: 'Sau khi tắt tự nhớ' })
})

test('người không có control: không xem được nháp; skill riêng của người khác bị che khi so sánh và tải', async () => {
  const other = (await a.spaces.create({ name: 'Riêng của A' })).id
  const sid = (await api.deps.systemDb.transaction((tx) => saveSkill(tx, api.deps.env.masterKey, { spaceId: other, ownerUserId: aId, name: 'rieng-cua-a', description: 'd', body: 'NOI-DUNG-RIENG', source: 'manual' }))).id
  await api.deps.systemDb.insert(schema.skillBot).values({ skillId: sid, botId, orgId, assignedBy: aId })
  try {
    await a.bots.draft.create({ botId })
    await expect(c.bots.draft.get({ botId })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(c.bots.versions.compare({ botId, a: 'live', b: 'draft' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(c.bots.versions.preview({ botId, target: 'draft' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect((await a.bots.draft.get({ botId }))).toBeTruthy()
    await a.bots.draft.discard({ botId })
    const live = (await a.bots.versions.list({ botId })).live
    const ca = await a.bots.versions.compare({ botId, a: 'live', b: 'live' })
    expect(ca.a.text).toContain('NOI-DUNG-RIENG')
    const cc = await c.bots.versions.compare({ botId, a: 'live', b: live })
    expect(cc.a.text).not.toContain('NOI-DUNG-RIENG')
    expect(cc.b.text).toContain('(skill riêng của người khác)')
    expect((await c.bots.versions.export({ botId, version: live })).text).not.toContain('NOI-DUNG-RIENG')
    expect((await a.bots.versions.export({ botId, version: live })).text).toContain('NOI-DUNG-RIENG')
  } finally { await api.deps.systemDb.delete(schema.skillBot).where(eq(schema.skillBot.skillId, sid)) }
})

test('câu thử và chạy: 0 câu không gọi runtime, có câu thì gọi bot-tests/start', async () => {
  expect(await a.bots.tests.run({ botId, candidate: { version: 1 } })).toEqual({ runId: null, caseCount: 0 })
  expect(runtimeCalls(api).some(([k]) => k === 'internal bot-tests/start')).toBe(false)
  const t = await a.bots.tests.create({ botId, input: { message: 'chào', mustInclude: ['dạ'], mustExclude: [], rubric: '' } })
  await expect(c.bots.tests.create({ botId, input: { message: 'x', mustInclude: ['y'], mustExclude: [], rubric: '' } })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect((await c.bots.tests.list({ botId })).map((x) => x.id)).toEqual([t.id])
  await a.bots.tests.update({ id: t.id, botId, input: { message: 'chào bạn', mustInclude: ['dạ'], mustExclude: [], rubric: '' } })
  const r = await a.bots.tests.run({ botId, candidate: { version: 1 } })
  expect(r.caseCount).toBe(1)
  expect(runtimeCalls(api).some(([k, body]) => k === 'internal bot-tests/start' && (body as { runId: string }).runId === r.runId)).toBe(true)
  const st = await a.bots.tests.status({ botId, runId: r.runId! })
  expect(st).toMatchObject({ id: r.runId, status: 'running', candidateKind: 'version', candidateVersion: 1 })
  await a.bots.tests.stop({ botId, runId: r.runId! })
  expect(runtimeCalls(api).some(([k]) => k === 'internal bot-tests/stop')).toBe(true)
  await expect(a.bots.tests.run({ botId, candidate: 'draft' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect((await a.bots.versions.list({ botId })).items.some((i) => i.version === 1 && i.tests !== null)).toBe(true)
  await a.bots.tests.remove({ id: t.id, botId })
  expect(await a.bots.tests.list({ botId })).toEqual([])
})

test('export trả tệp aris.team đọc lại được', async () => {
  const e = await a.bots.versions.export({ botId, version: 1 })
  expect(e.filename).toBe('kiem-kho-ban-1.aris-team.md')
  const p = parseTeamFile(e.text)
  expect(p.ok).toBe(true)
  if (p.ok) expect(p.file.bots[0]!.name).toBe('Kiểm Kho')
})

test('dismissCard: cần control và thẻ phải thuộc bot', async () => {
  await expect(c.bots.versions.dismissCard({ botId, messageId: 'x' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(a.bots.versions.dismissCard({ botId, messageId: 'khong-co' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})
