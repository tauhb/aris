import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest'
import { schema } from '@aris/db'
import { startSubagentHarness } from './helpers/subagent-harness.ts'
import { privateSession } from '../src/session-key.ts'

let h: Awaited<ReturnType<typeof startSubagentHarness>>
const textOf = (c: unknown): string => typeof c === 'string' ? c : Array.isArray(c) ? c.map((x) => (x && typeof x === 'object' && 'text' in x ? String((x as { text: unknown }).text) : '')).join('') : JSON.stringify(c)
/** Kết quả tool cuối cùng trong request gần nhất của model. */
const lastToolText = async (_name: string) => textOf(h.mock.requests.at(-1)!.messages.filter((m) => m.role === 'tool').at(-1)?.content ?? '')
const call = (ask: string, name: string, args: Record<string, unknown>) => h.mock.script({ when: h.said(ask), reply: { toolCall: { name, args } } })
beforeAll(async () => {
  h = await startSubagentHarness()
  await h.db.update(schema.bot).set({ fleetEnabled: true }).where(eq(schema.bot.id, 'b1'))
  await h.db.insert(schema.bot).values({ id: 'con', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Con', description: 'mô tả', instructions: 'CHI_DAN_CON', modelProvider: 'c1', modelId: 'mock-a', createdByBotId: 'b1' })
  await h.db.insert(schema.thread).values({ orgId: 'o1', spaceId: 's1', botId: 'con' })
  await h.db.insert(schema.bot).values({ id: 'la', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Lạ', instructions: 'BI_MAT_CUA_BOT_LA' })
})
afterEach(async () => { await h.quiet() }, 130_000)
afterAll(async () => { await h?.close() })

test('list_fleet chỉ thấy con của mình, có bot_id thì có chỉ dẫn và version', async () => {
  call('xem đội', 'list_fleet', {})
  await h.prompt('f1', 'xem đội'); await h.runIs('f1', 'completed')
  const text = await lastToolText('list_fleet')
  expect(text).toContain('"Con"'); expect(text).toContain('1/10')
  expect(text).not.toContain('Lạ')
  call('xem con', 'list_fleet', { bot_id: 'con' })
  await h.prompt('f2', 'xem con'); await h.runIs('f2', 'completed')
  const one = await lastToolText('list_fleet')
  expect(one).toContain('CHI_DAN_CON'); expect(one).toContain('"version":0')
}, 120_000)
test('bot không phải con thì bị từ chối', async () => {
  call('xem lạ', 'list_fleet', { bot_id: 'la' })
  await h.prompt('f3', 'xem lạ'); await h.runIs('f3', 'completed')
  const text = await lastToolText('list_fleet')
  expect(text).toContain('không do bạn tạo'); expect(text).not.toContain('BI_MAT_CUA_BOT_LA')
}, 120_000)
test('lượt không do người dùng bắt đầu không dùng được, kể cả list_fleet', async () => {
  await h.db.insert(schema.run).values({ id: 'f4', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', trigger: 'bot_message' })
  call('do bot giao', 'list_fleet', {})
  await h.rt.supervisor.prompt({ botId: privateSession('b1'), runId: 'f4', text: 'do bot giao', mode: 'followup' })
  await h.runIs('f4', 'completed')
  expect(await lastToolText('list_fleet')).toContain('người dùng bắt đầu')
}, 120_000)
test('tin bot khác lọt vào lượt đang chạy cũng khoá', async () => {
  const d = await h.rt.gate.check({ botId: 'b1', runId: 'f1', relatedRunIds: ['f4'], toolCallId: 'x1', tool: 'list_fleet', args: {} })
  expect(d).toMatchObject({ verdict: 'deny' })
})
test('fleet tắt thì từ chối', async () => {
  await h.db.update(schema.bot).set({ fleetEnabled: false }).where(eq(schema.bot.id, 'b1'))
  try {
    const d = await h.rt.gate.check({ botId: 'b1', runId: 'f1', toolCallId: 'x2', tool: 'list_fleet', args: {} })
    expect(d).toMatchObject({ verdict: 'deny', reason: expect.stringContaining('fleet đang tắt') })
  } finally { await h.db.update(schema.bot).set({ fleetEnabled: true }).where(eq(schema.bot.id, 'b1')) }
})
test('organize_bot xếp con vào section, không có thẻ; không xếp được bot lạ', async () => {
  const from = h.cards.length
  call('xếp con', 'organize_bot', { bot_id: 'con', section: 'Công nợ' })
  await h.prompt('f5', 'xếp con'); await h.runIs('f5', 'completed')
  const [c] = await h.db.select().from(schema.bot).where(eq(schema.bot.id, 'con'))
  expect(c.sectionId).toBeTruthy()
  expect(h.cards.slice(from).filter((x) => x.kind === 'tool-approval')).toEqual([])
  call('xếp lạ', 'organize_bot', { bot_id: 'la', section: 'Công nợ' })
  await h.prompt('f6', 'xếp lạ'); await h.runIs('f6', 'completed')
  const [l] = await h.db.select().from(schema.bot).where(eq(schema.bot.id, 'la'))
  expect(l.sectionId).toBeNull()
}, 120_000)
test('subagent không thấy và không gọi được tool quản lý', async () => {
  h.giao('giao con xem', 'việc xem đội')
  await h.prompt('f7', 'giao con xem')
  await h.until(() => h.mock.requests.some((r) => h.childAsked('việc xem đội')(r)))
  const req = h.mock.requests.find((r) => h.childAsked('việc xem đội')(r))!
  // Đối chứng: chính bot có đủ tool, nên việc con không có là do bridge chặn chứ không phải tool chưa đăng ký.
  const parent = h.mock.requests.find((r) => h.said('giao con xem')(r))!
  expect(parent.toolNames).toEqual(expect.arrayContaining(['list_fleet', 'organize_bot', 'spawn_bot', 'set_child_instructions', 'set_child_bot_model', 'create_child_routine']))
  for (const n of ['list_fleet', 'organize_bot', 'spawn_bot', 'set_child_instructions', 'set_child_bot_model', 'create_child_routine']) expect(req.toolNames).not.toContain(n)
}, 120_000)
test('bot chưa bật fleet không có tool trong danh sách của model', async () => {
  const [th] = await h.db.insert(schema.thread).values({ orgId: 'o1', spaceId: 's1', botId: 'la' }).returning()
  await h.db.update(schema.bot).set({ modelProvider: 'c1', modelId: 'mock-a' }).where(eq(schema.bot.id, 'la'))
  await h.db.insert(schema.run).values({ id: 'f8', orgId: 'o1', spaceId: 's1', threadId: th!.id, botId: 'la' })
  await h.rt.supervisor.prompt({ botId: privateSession('la'), runId: 'f8', text: 'câu của bot lạ', mode: 'followup' })
  await h.runIs('f8', 'completed')
  const req = h.mock.requests.find((r) => h.said('câu của bot lạ')(r))!
  expect(req.toolNames.length).toBeGreaterThan(0)
  expect(req.toolNames).not.toContain('list_fleet')
  expect(req.toolNames).not.toContain('spawn_bot')
}, 120_000)

// Siết quyền: lời gọi tới thẳng Fleet.handleCall (không qua cửa duyệt) vẫn bị kiểm.
const direct = (tool: string, args: Record<string, unknown>, o: { runId?: string; scope?: string } = {}) =>
  h.rt.fleet.handleCall(o.scope ?? 'space:s1', { type: 'computer.call', callId: 'c', botId: 'b1', runId: o.runId, tool, args } as never)
test('children lọc theo chủ: con của bot b1 nhưng khác chủ không hiện trong list', async () => {
  await h.db.insert(schema.user).values({ id: 'u2', name: 'U2', email: 'u2@x.vn' })
  await h.db.insert(schema.bot).values({ id: 'conlech', orgId: 'o1', spaceId: 's1', ownerId: 'u2', name: 'ConLech', instructions: 'x', createdByBotId: 'b1' })
  const r = await direct('fleet.list', {}, { runId: 'f1' })
  expect(r.ok).toBe(true)
  expect(r.text).toContain('"Con"'); expect(r.text).not.toContain('ConLech'); expect(r.text).toContain('1/10')
})
test('handleCall gọi thẳng: scope sai bị từ chối', async () => {
  const r = await direct('fleet.list', {}, { runId: 'f1', scope: 'space:khac' })
  expect(r).toMatchObject({ ok: false }); expect(r.text).toContain('DENIED')
})
test('handleCall gọi thẳng: run của bot khác bị từ chối', async () => {
  await h.db.insert(schema.run).values({ id: 'fz1', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'la', status: 'completed' })
  const r = await direct('fleet.list', {}, { runId: 'fz1' })
  expect(r).toMatchObject({ ok: false }); expect(r.text).toContain('DENIED')
})
test('handleCall gọi thẳng: run lạ (không có) bị từ chối', async () => {
  const r = await direct('fleet.list', {}, { runId: 'khong-co-run' })
  expect(r).toMatchObject({ ok: false }); expect(r.text).toContain('DENIED')
})
test('handleCall gọi thẳng: run trigger bot_message bị từ chối', async () => {
  const r = await direct('fleet.list', {}, { runId: 'f4' })
  expect(r).toMatchObject({ ok: false }); expect(r.text).toContain('người dùng bắt đầu')
  const r2 = await direct('fleet.list', { relatedRunIds: ['f4'] }, { runId: 'f1' })
  expect(r2).toMatchObject({ ok: false })
})
test('gate: tool fleet mà gate không có fleet thì deny', async () => {
  const { Gate } = await import('../src/approvals/gate.ts')
  const g = new Gate({ db: h.db, master: h.master, projector: h.rt.projector })
  const d = await g.check({ botId: 'b1', runId: 'f1', toolCallId: 'nf1', tool: 'list_fleet', args: {} })
  expect(d).toMatchObject({ verdict: 'deny' })
})
test('organize: tên section sai thành lỗi BAD_PARAMS có lời, không INTERNAL', async () => {
  const r = await direct('fleet.organize', { bot_id: 'con', section: 'x'.repeat(100) }, { runId: 'f1' })
  expect(r.ok).toBe(false); expect(r.text).toContain('BAD_PARAMS'); expect(r.text).toContain('tối đa')
})

// Tắt fleet (Task 7): gate.cancelTools và route nội bộ chỉ huỷ thẻ tool fleet.
test('cancelTools: thẻ spawn_bot thành cancelled, thẻ shell đang chờ không bị đụng', async () => {
  await h.db.insert(schema.run).values({ id: 'ct1', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', status: 'completed' })
  await h.setMode('ask')
  const { FLEET_HARD_TOOLS } = await import('../src/bots/fleet.ts')
  const from = h.cards.length
  const spawn = h.rt.gate.check({ botId: 'b1', runId: 'ct1', toolCallId: 'ct-spawn', tool: 'spawn_bot', args: { name: 'Tín', description: 'd', instructions: 'i' } })
  await h.waitingCard('spawn_bot', from)
  const shell = h.rt.gate.check({ botId: 'b1', runId: 'ct1', toolCallId: 'ct-shell', tool: 'shell', args: { command: 'ls' } })
  await h.waitingCard('shell', from)
  await h.rt.gate.cancelTools('b1', FLEET_HARD_TOOLS)
  expect(await spawn).toMatchObject({ verdict: 'deny' })
  expect(h.cards.slice(from).some((x) => x.tool === 'spawn_bot' && x.state === 'cancelled')).toBe(true)
  expect(h.cards.slice(from).some((x) => x.tool === 'shell' && x.state !== 'waiting')).toBe(false)
  // Thẻ shell vẫn trả lời được: chưa bị huỷ.
  await h.rt.gate.answer({ cardId: h.cardOf('shell', from).id, userId: 'u1', decision: 'deny' })
  expect(await shell).toMatchObject({ verdict: 'deny' })
  expect(h.cards.slice(from).some((x) => x.tool === 'shell' && x.state === 'denied')).toBe(true)
}, 120_000)
test('POST /internal/bots/fleet-off huỷ thẻ fleet của bot; thiếu botId thì 400, sai khoá thì 403', async () => {
  await h.db.insert(schema.run).values({ id: 'ct2', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', status: 'completed' })
  const from = h.cards.length
  const spawn = h.rt.gate.check({ botId: 'b1', runId: 'ct2', toolCallId: 'ct2-spawn', tool: 'spawn_bot', args: { name: 'Hà', description: 'd', instructions: 'i' } })
  await h.waitingCard('spawn_bot', from)
  const post = (body: unknown, secret = 's') => fetch(`${h.rt.internalUrl}/internal/bots/fleet-off`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-aris-internal': secret }, body: JSON.stringify(body) })
  expect((await post({}, 'sai')).status).toBe(403)
  expect((await post({})).status).toBe(400)
  expect((await post({ botId: 'b1' })).status).toBe(200)
  expect(await spawn).toMatchObject({ verdict: 'deny' })
  expect(h.cards.slice(from).some((x) => x.tool === 'spawn_bot' && x.state === 'cancelled')).toBe(true)
}, 120_000)

// Bật fleet khi runner đang chạy: tool tới model ở request kế tiếp, không cần khởi động lại runner.
const ask = async (botId: string, threadId: string, runId: string, text: string) => {
  await h.db.insert(schema.run).values({ id: runId, orgId: 'o1', spaceId: 's1', threadId, botId })
  await h.rt.supervisor.prompt({ botId: privateSession(botId), runId, text, mode: 'followup' })
  await h.runIs(runId, 'completed')
  return h.mock.requests.find((r) => h.said(text)(r))!
}
test('bật fleet khi runner đang chạy: sau botUpdated, request kế tiếp có list_fleet', async () => {
  await h.db.insert(schema.bot).values({ id: 'nong', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Nóng', instructions: 'x', modelProvider: 'c1', modelId: 'mock-a' })
  const [th] = await h.db.insert(schema.thread).values({ orgId: 'o1', spaceId: 's1', botId: 'nong' }).returning()
  const before = await ask('nong', th!.id, 'hot1', 'trước khi bật')
  expect(before.toolNames.length).toBeGreaterThan(0)
  expect(before.toolNames).not.toContain('list_fleet')
  await h.db.update(schema.bot).set({ fleetEnabled: true }).where(eq(schema.bot.id, 'nong'))
  await h.rt.supervisor.botUpdated('nong')
  const after = await ask('nong', th!.id, 'hot2', 'sau khi bật')
  expect(after.toolNames).toEqual(expect.arrayContaining(['list_fleet', 'organize_bot', 'spawn_bot', 'set_child_instructions', 'set_child_bot_model', 'create_child_routine']))
}, 120_000)
test('session.ensure lúc đã có handle cũng cập nhật cờ fleet', async () => {
  await h.db.insert(schema.bot).values({ id: 'ens', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Ens', instructions: 'x', modelProvider: 'c1', modelId: 'mock-a' })
  const [th] = await h.db.insert(schema.thread).values({ orgId: 'o1', spaceId: 's1', botId: 'ens' }).returning()
  const before = await ask('ens', th!.id, 'ens1', 'ensure trước')
  expect(before.toolNames).not.toContain('list_fleet')
  await h.db.update(schema.bot).set({ fleetEnabled: true }).where(eq(schema.bot.id, 'ens'))
  // Supervisor quên bot đã ensure (ví dụ API khởi động lại) nên gửi lại session.ensure; bridge vẫn giữ handle.
  ;(h.rt.supervisor as unknown as { live: Map<string, { ensured: Set<string> }> }).live.get('space:s1')!.ensured.delete('ens')
  const after = await ask('ens', th!.id, 'ens2', 'ensure sau')
  expect(after.toolNames).toContain('list_fleet')
}, 120_000)

test('list_fleet: mỗi con có waiting theo việc đang chờ người hay không', async () => {
  const con = (text: string, name: string) => (JSON.parse(text.replace(/^[^{]*/, '')) as { bots: Array<{ name: string; waiting: boolean }> }).bots.find((b) => b.name === name)
  const list = async () => { const r = await h.rt.fleet.handleCall('space:s1', { type: 'computer.call', callId: 'w', botId: 'b1', runId: 'lw1', tool: 'fleet.list', args: {} } as never); expect(r.ok).toBe(true); return r.text as string }
  await h.db.insert(schema.run).values({ id: 'lw1', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', status: 'completed' })
  expect(con(await list(), 'Con')?.waiting).toBe(false)
  const [th] = await h.db.select().from(schema.thread).where(eq(schema.thread.botId, 'con'))
  await h.db.insert(schema.run).values({ id: 'lw2', orgId: 'o1', spaceId: 's1', threadId: th!.id, botId: 'con', status: 'completed' })
  const m = await h.rt.projector.postCard('con', 'lw2', { kind: 'tool-approval', id: 'lw-c', botId: 'con', tool: 'shell', summary: 'x', state: 'waiting', since: new Date().toISOString() })
  expect(con(await list(), 'Con')?.waiting).toBe(true)
  await h.rt.projector.updateCard(m, { kind: 'tool-approval', id: 'lw-c', botId: 'con', tool: 'shell', summary: 'x', state: 'denied' })
  expect(con(await list(), 'Con')?.waiting).toBe(false)
})

test('huỷ thẻ: lý do trên thẻ và lời trả cho bot đúng với việc đã xảy ra', async () => {
  const { FLEET_HARD_TOOLS } = await import('../src/bots/fleet.ts')
  await h.db.insert(schema.run).values({ id: 'hu0', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', status: 'completed' })
  const ask = async (id: string) => {
    const from = h.cards.length
    const out = h.rt.gate.check({ botId: 'b1', runId: 'hu0', toolCallId: id, tool: 'spawn_bot', args: { name: `Tên ${id}`, description: 'd', instructions: 'i' } })
    await h.waitingCard('spawn_bot', from)
    return { from, out }
  }
  const cardAfter = (from: number) => h.cards.slice(from).find((x) => x.tool === 'spawn_bot' && x.state === 'cancelled')
  // Tắt công tắc.
  let a = await ask('hu1')
  await h.rt.gate.cancelTools('b1', FLEET_HARD_TOOLS, 'fleet-off')
  let r = await a.out as { reason: string }
  expect(r.reason).toContain('tắt quản lý bot con'); expect(r.reason).not.toContain('nhắn tin')
  expect(cardAfter(a.from)).toMatchObject({ cancelReason: 'fleet-off' })
  // Gọi lại đúng lời gọi đó (runner nối lại): vẫn lý do đó.
  expect(await h.rt.gate.check({ botId: 'b1', runId: 'hu0', toolCallId: 'hu1', tool: 'spawn_bot', args: { name: 'Tên hu1', description: 'd', instructions: 'i' } })).toMatchObject({ verdict: 'deny', reason: expect.stringContaining('tắt quản lý bot con') })
  // Bấm Dừng.
  a = await ask('hu2')
  await h.rt.supervisor.cancel(privateSession('b1'), { stop: true })
  r = await a.out as { reason: string }
  expect(r.reason).toContain('dừng'); expect(r.reason).not.toContain('nhắn tin')
  expect(cardAfter(a.from)).toMatchObject({ cancelReason: 'stopped' })
  // Tin mới của người.
  a = await ask('hu3')
  await h.db.insert(schema.run).values({ id: 'hu-tin', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  h.mock.script({ when: h.once(h.said('tin chen ngang')), reply: { text: 'ok' } })
  await h.rt.supervisor.prompt({ botId: privateSession('b1'), runId: 'hu-tin', text: 'tin chen ngang', mode: 'followup' })
  r = await a.out as { reason: string }
  expect(r.reason).toContain('nhắn tin khác')
  expect(cardAfter(a.from)).toMatchObject({ cancelReason: 'new-message' })
  await h.runIs('hu-tin', 'completed')
}, 60_000)
