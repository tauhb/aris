// NC16: bot xem lịch sử phiên bản và đề xuất quay về qua tool chat; thẻ bot-restore do runtime tự quản; các đường ghi của runtime ra phiên bản.
import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'
import { applyBotChange, ensureBotVersion, listBotVersions, recordBotVersion, schema } from '@aris/db'
import { startSubagentHarness } from './helpers/subagent-harness.ts'

let h: Awaited<ReturnType<typeof startSubagentHarness>>
const SECRET_BODY = 'NOI-DUNG-CHI-DAN-BI-MAT'
const textOf = (c: unknown): string => typeof c === 'string' ? c : Array.isArray(c) ? c.map((x) => (x && typeof x === 'object' && 'text' in x ? String((x as { text: unknown }).text) : '')).join('') : JSON.stringify(c)
const lastToolResult = () => textOf(h.mock.requests.at(-1)!.messages.filter((m) => m.role === 'tool').at(-1)?.content ?? '')
const versions = (botId = 'b1', limit = 20) => listBotVersions(h.db, h.master, { botId, limit })
const restoreCards = (from = 0) => h.cards.slice(from).filter((c) => c.kind === 'bot-restore')
const restoreCard = (body: Record<string, unknown>) => fetch(`${h.rt.internalUrl}/internal/bots/restore-card`, { method: 'POST', headers: { 'x-aris-internal': 's', 'content-type': 'application/json' }, body: JSON.stringify(body) })
  .then(async (r) => ({ status: r.status, body: await r.json() as Record<string, unknown> }))
const skillsApi = (path: string, method: string, body: unknown) => fetch(`${h.rt.internalUrl}/internal/skills${path}`, { method, headers: { 'x-aris-internal': 's', 'content-type': 'application/json' }, body: JSON.stringify(body) })

beforeAll(async () => {
  h = await startSubagentHarness()
  // Lúc khởi động runtime chạy nền backfillBotVersions (bản đầu cho bot chưa có bản). Chờ nó ghi xong bản của b1 (điều kiện, không phải thời gian), rồi dọn để bản 1 của test ghi theo chế độ 'never'.
  for (let i = 0; i < 200 && !(await h.db.select({ id: schema.botVersion.id }).from(schema.botVersion).where(eq(schema.botVersion.botId, 'b1')).limit(1)).length; i++) await new Promise((r) => setTimeout(r, 50))
  await h.db.delete(schema.botVersion).where(eq(schema.botVersion.botId, 'b1'))
  await h.setMode('never')
  await h.db.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' })
  // Bản 1: chỉ dẫn mẫu, chế độ Không hỏi. Bản 2: chỉ dẫn mới (nội dung không được lộ qua list_bot_versions).
  await ensureBotVersion(h.db, h.master, 'b1')
  await h.db.transaction((tx) => applyBotChange(tx, h.master, { botId: 'b1', changes: { instructions: SECRET_BODY }, by: 'user:u1' }))
  await recordBotVersion(h.db, h.master, { botId: 'b1', by: 'user:u1', source: 'panel', note: 'đổi chỉ dẫn' })
})
afterEach(async () => { await h.quiet() }, 130_000)
afterAll(async () => { await h?.close() })

test('list_bot_versions trả tóm tắt, không có nội dung chỉ dẫn', async () => {
  h.mock.script({ when: h.once(h.said('xem lịch sử')), reply: { toolCall: { name: 'list_bot_versions', args: {} } } })
  await h.prompt('v1', 'xem lịch sử'); await h.runIs('v1', 'completed')
  const out = lastToolResult()
  expect(out).toContain('Bản 2')
  expect(out).toContain('chỉ dẫn')
  expect(out).toContain('đổi chỉ dẫn')
  expect(out).not.toContain(SECRET_BODY)
}, 120_000)

test('propose_bot_restore đăng thẻ chờ, không đổi bot; bản nới quyền đánh dấu widens', async () => {
  const from = h.cards.length
  h.mock.script({ when: h.once(h.said('quay lại bản 1')), reply: { toolCall: { name: 'propose_bot_restore', args: { version: 1, reason: 'bản mới kém' } } } })
  await h.prompt('v2', 'quay lại bản 1'); await h.runIs('v2', 'completed')
  expect(restoreCards(from)).toHaveLength(1)
  expect(restoreCards(from)[0]).toMatchObject({ kind: 'bot-restore', botId: 'b1', version: 1, live: 2, reason: 'bản mới kém', state: 'waiting', widens: [], changes: ['chỉ dẫn'] })
  expect(lastToolResult()).toContain('chờ người duyệt')
  expect((await h.db.select().from(schema.bot).where(eq(schema.bot.id, 'b1')))[0]!.instructions).toBe(SECRET_BODY)

  // Bản 1 có chế độ Không hỏi; bản 3 thu về Hỏi: quay về không đổi mức duyệt nên không nới quyền.
  await h.setMode('ask')
  await recordBotVersion(h.db, h.master, { botId: 'b1', by: 'user:u1', source: 'panel' })
  const from2 = h.cards.length
  h.mock.script({ when: h.once(h.said('quay lại bản 1 nữa')), reply: { toolCall: { name: 'propose_bot_restore', args: { version: 1, reason: 'thử lại' } } } })
  await h.prompt('v2b', 'quay lại bản 1 nữa'); await h.runIs('v2b', 'completed')
  expect(restoreCards(from2)[0]).toMatchObject({ live: 3, widens: [], changes: ['chỉ dẫn'] })
  await h.setMode('never')
}, 120_000)

test('propose_bot_restore từ chối bản đang dùng, bản không có, bot con và phiên khách', async () => {
  const live = await ensureBotVersion(h.db, h.master, 'b1')
  const call = (botId: string, args: unknown, session?: string) => h.rt.botSettings.handleCall('space:s1', { type: 'computer.call', callId: 'x', botId, session, tool: 'bot.proposeRestore', args } as never)
  const before = restoreCards().length
  expect(await call('b1', { version: live, reason: 'r' })).toMatchObject({ ok: false, text: expect.stringContaining('đang dùng') })
  expect(await call('b1', { version: 99, reason: 'r' })).toMatchObject({ ok: false, text: expect.stringContaining('NOT_FOUND') })
  expect(await call('b1', { version: 1 })).toMatchObject({ ok: false, text: expect.stringContaining('reason') })
  expect(await call('b1', { version: 1, reason: 'r' }, 'b1!khach')).toMatchObject({ ok: false, text: expect.stringContaining('DENIED') })
  await h.db.insert(schema.bot).values({ id: 'con', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'CON', modelProvider: 'c1', modelId: 'mock-a', createdByBotId: 'b1' })
  expect(await call('con', { version: 1, reason: 'r' })).toMatchObject({ ok: false, text: expect.stringContaining('Bot con') })
  expect(restoreCards()).toHaveLength(before)
}, 120_000)

test('restore-card đổi trạng thái và chèn ghi chú; bỏ đề xuất không chèn; bấm lại không chèn lần nữa', async () => {
  const inject = vi.spyOn(h.rt.supervisor, 'injectAll')
  // Hai thẻ riêng của test này (không dựa vào thẻ của test trước).
  const live = await ensureBotVersion(h.db, h.master, 'b1')
  const propose = async (run: string, ask: string) => {
    const from = h.cards.length
    h.mock.script({ when: h.once(h.said(ask)), reply: { toolCall: { name: 'propose_bot_restore', args: { version: 1, reason: ask } } } })
    await h.prompt(run, ask); await h.runIs(run, 'completed')
    return restoreCards(from)[0]!
  }
  const card = await propose('v4a', 'đề xuất để bấm quay về')
  const other = await propose('v4b', 'đề xuất để bỏ')
  expect(card.live).toBe(live)
  expect((await restoreCard({ messageId: card.id, userId: 'nguoi-la', state: 'restored', version: live + 1 })).status).toBe(403)
  expect(inject).not.toHaveBeenCalled()
  expect((await restoreCard({ messageId: card.id, userId: 'u1', state: 'restored', version: live + 1 })).body).toMatchObject({ ok: true })
  expect(h.cards.filter((c) => c.kind === 'bot-restore' && c.id === card.id).at(-1)).toMatchObject({ state: 'applied', resultVersion: live + 1, version: 1 })
  expect(inject).toHaveBeenCalledTimes(1)
  expect(inject).toHaveBeenCalledWith('b1', expect.stringContaining(`quay về bản 1 (thành bản ${live + 1})`))
  await restoreCard({ messageId: card.id, userId: 'u1', state: 'restored', version: live + 1 })
  expect(inject).toHaveBeenCalledTimes(1)

  expect((await restoreCard({ messageId: other.id, userId: 'u1', state: 'dismissed' })).body).toMatchObject({ ok: true })
  expect(h.cards.filter((c) => c.kind === 'bot-restore' && c.id === other.id).at(-1)).toMatchObject({ state: 'dismissed' })
  expect(inject).toHaveBeenCalledTimes(1)
  expect((await restoreCard({ messageId: other.id, userId: 'u1', state: 'khac' })).status).toBe(400)
  inject.mockRestore()
}, 120_000)

test('restore-card: hai lần bấm song song chỉ chèn một ghi chú và cập nhật thẻ một lần', async () => {
  const inject = vi.spyOn(h.rt.supervisor, 'injectAll')
  const live = await ensureBotVersion(h.db, h.master, 'b1')
  const from = h.cards.length
  h.mock.script({ when: h.once(h.said('đề xuất bấm đúp')), reply: { toolCall: { name: 'propose_bot_restore', args: { version: 1, reason: 'đúp' } } } })
  await h.prompt('v4c', 'đề xuất bấm đúp'); await h.runIs('v4c', 'completed')
  const card = restoreCards(from)[0]!
  const body = { messageId: card.id, userId: 'u1', state: 'restored', version: live + 1 }
  const rs = await Promise.all([restoreCard(body), restoreCard(body), restoreCard(body)])
  expect(rs.map((r) => r.status)).toEqual([200, 200, 200])
  expect(inject).toHaveBeenCalledTimes(1)
  expect(h.cards.filter((c) => c.kind === 'bot-restore' && c.id === card.id && c.state === 'applied')).toHaveLength(1)
  inject.mockRestore()
}, 120_000)

test('bot cha đổi chỉ dẫn bot con ra bản chat; lưu skill ra bản skill cho bot đang gán', async () => {
  // Bot cha b1 đổi chỉ dẫn của con.
  await h.db.update(schema.bot).set({ fleetEnabled: true }).where(eq(schema.bot.id, 'b1'))
  await h.rt.supervisor.botUpdated('b1')
  await h.db.insert(schema.run).values({ id: 'g1', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', status: 'completed' })
  await h.db.update(schema.bot).set({ instructions: 'CHI_DAN_CON' }).where(eq(schema.bot.id, 'con'))
  await h.db.insert(schema.thread).values({ orgId: 'o1', spaceId: 's1', botId: 'con' })
  await ensureBotVersion(h.db, h.master, 'con')
  const from = h.cards.length
  h.mock.script({ when: h.once(h.said('đổi chỉ dẫn con')), reply: { toolCall: { name: 'set_child_instructions', args: { bot_id: 'con', instructions: 'MOI', expected_version: 0 } } } })
  await h.prompt('v5', 'đổi chỉ dẫn con'); await h.waitingCard('set_child_instructions', from)
  await h.rt.gate.answer({ cardId: h.cardOf('set_child_instructions', from).id, userId: 'u1', decision: 'once' })
  await h.runIs('v5', 'completed')
  expect((await versions('con', 1))[0]).toMatchObject({ source: 'chat', by: 'bot:b1', changes: ['chỉ dẫn'] })

  // Skill do người tạo và gán cho b1: bản panel; sửa nội dung: bản skill; bỏ gán: bản panel.
  await ensureBotVersion(h.db, h.master, 'b1') // gom thay đổi fleetEnabled ở trên vào một bản drift
  const created = await skillsApi('', 'POST', { userId: 'u1', orgId: 'o1', name: 'quy-trinh', description: 'mô tả', body: 'BUOC 1', allSpaces: false, spaceIds: ['s1'], botIds: ['b1'] })
  expect(created.status).toBe(200)
  const { id } = await created.json() as { id: string }
  expect((await versions('b1', 1))[0]).toMatchObject({ source: 'panel', by: 'user:u1', changes: ['thêm skill quy-trinh'] })
  expect((await skillsApi(`/${id}`, 'PATCH', { userId: 'u1', body: 'BUOC 1 VA 2' })).status).toBe(200)
  expect((await versions('b1', 1))[0]).toMatchObject({ source: 'skill', by: 'user:u1', changes: ['nội dung skill quy-trinh'] })
  expect((await skillsApi(`/${id}/bots/b1?userId=u1`, 'DELETE', undefined)).status).toBe(200)
  expect((await versions('b1', 1))[0]).toMatchObject({ source: 'panel', by: 'user:u1' })
  expect((await skillsApi(`/${id}/bots`, 'POST', { userId: 'u1', botId: 'b1' })).status).toBe(200)
  expect((await versions('b1', 1))[0]).toMatchObject({ source: 'panel', changes: ['thêm skill quy-trinh'] })

  // Xoá (lưu trữ) skill cá nhân đang gán: bot ra bản skill "gỡ skill", mở danh sách không còn drift.
  expect((await skillsApi(`/${id}?userId=u1`, 'DELETE', undefined)).status).toBe(200)
  expect((await versions('b1', 1))[0]).toMatchObject({ source: 'skill', by: 'user:u1', changes: ['gỡ skill quy-trinh'] })
  const before = (await versions('b1', 50)).length
  await ensureBotVersion(h.db, h.master, 'b1')
  expect((await versions('b1', 50)).length).toBe(before)
}, 180_000)
