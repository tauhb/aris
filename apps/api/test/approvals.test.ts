import { afterAll, beforeAll, expect, test } from 'vitest'
import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { putSecret, recordDecision, schema } from '@aris/db'
import { secretValueRedactor } from '../src/approvals.ts'
import { rpcClient, runtimeCalls, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi
let a: ReturnType<typeof rpcClient>, b: ReturnType<typeof rpcClient>, c: ReturnType<typeof rpcClient>, e: ReturnType<typeof rpcClient>
let aId: string, cId: string, spaceId: string, aBot: string
beforeAll(async () => {
  api = await startTestApi()
  a = rpcClient(api, await api.signUp('a@anphat.vn', 'Minh Anh'))
  b = rpcClient(api, await api.signUp('b@khac.vn', 'Khác'))
  const me = await a.me.get(); aId = me.user.id
  const orgId = me.org.id
  spaceId = (await a.spaces.create({ name: 'Phòng Kế toán' })).id
  aBot = (await a.bots.create({ spaceId, name: 'Kiểm Kho', mascot: 'lam' })).id
  await a.members.invite({ email: 'c@anphat.vn', role: 'member' })
  c = rpcClient(api, await api.signUp('c@anphat.vn', 'Bảo'))
  cId = (await c.me.get()).user.id
  await a.members.invite({ email: 'e@anphat.vn', role: 'member' })
  e = rpcClient(api, await api.signUp('e@anphat.vn', 'Chị Lan'))
  const eId = (await e.me.get()).user.id
  await api.deps.systemDb.insert(schema.spaceMember).values([{ spaceId, userId: cId, orgId, role: 'member' }, { spaceId, userId: eId, orgId, role: 'admin' }])
})
afterAll(async () => { await api?.close() })

test('bấm duyệt: API chỉ kiểm bot thấy được, quyền theo thread do runtime kiểm; người ngoài tổ chức không thấy bot', async () => {
  await c.approvals.answer({ botId: aBot, cardId: 'k0', decision: 'once' })
  expect(runtimeCalls(api)).toContainEqual(['internal approvals/answer', { botId: aBot, cardId: 'k0', userId: cId, decision: 'once' }])
  await expect(b.approvals.answer({ botId: aBot, cardId: 'k1', decision: 'once' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await a.approvals.answer({ botId: aBot, cardId: 'k1', decision: 'always', pattern: 'bao-cao' })
  expect(runtimeCalls(api)).toContainEqual(['internal approvals/answer', { botId: aBot, cardId: 'k1', userId: aId, decision: 'always', pattern: 'bao-cao' }])
  await a.approvals.answer({ botId: aBot, cardId: 'k2', decision: 'here' })
  expect(runtimeCalls(api)).toContainEqual(['internal approvals/answer', { botId: aBot, cardId: 'k2', userId: aId, decision: 'here' }])
})

test('chế độ: thành viên thường không đổi được; space đặt tối thiểu thì không lỏng hơn được', async () => {
  expect(await c.approvals.get({ botId: aBot })).toMatchObject({ mode: 'risky', spaceMin: 'never', spaceName: 'Phòng Kế toán', canEdit: false, canEditSpace: false })
  expect(await a.approvals.get({ botId: aBot })).toMatchObject({ canEdit: true, canEditSpace: true })
  await expect(c.approvals.setMode({ botId: aBot, mode: 'never' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect(await a.approvals.setMode({ botId: aBot, mode: 'never' })).toEqual({ mode: 'never' })

  await expect(c.approvals.space.set({ spaceId, minMode: 'ask' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect(await c.approvals.space.get({ spaceId })).toMatchObject({ minMode: 'never', canManage: false })
  expect(await e.approvals.space.set({ spaceId, minMode: 'auto' })).toEqual({ minMode: 'auto' })
  await expect(a.approvals.setMode({ botId: aBot, mode: 'never' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect(await a.approvals.setMode({ botId: aBot, mode: 'ask' })).toEqual({ mode: 'ask' })
  expect(await a.approvals.get({ botId: aBot })).toMatchObject({ mode: 'ask', spaceMin: 'auto' })
  await e.approvals.space.set({ spaceId, minMode: 'never' })
})

test('luật: bot theo quyền control, space theo owner/admin; luật space không gỡ được từ bot', async () => {
  const r = await a.approvals.rules.add({ botId: aBot, effect: 'allow', tool: 'write_file', pattern: 'bao-cao' })
  expect(r).toMatchObject({ scope: 'bot', tool: 'write_file', pattern: 'bao-cao', createdBy: aId, createdByName: 'Minh Anh', canRemove: true })
  const [row] = await api.deps.systemDb.select().from(schema.approvalRule)
  expect(row).toMatchObject({ botId: aBot, spaceId, effect: 'allow' })
  await expect(c.approvals.rules.add({ botId: aBot, effect: 'allow', tool: 'shell' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(c.approvals.rules.add({ spaceId, effect: 'block', tool: 'shell', pattern: 'rm *' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  const sr = await e.approvals.rules.add({ spaceId, effect: 'block', tool: 'shell', pattern: 'rm *' })
  expect(sr).toMatchObject({ scope: 'space', createdByName: 'Chị Lan' })

  const seen = await c.approvals.rules.list({ botId: aBot })
  expect(seen.canEdit).toBe(false)
  expect(seen.rules.map((x) => [x.scope, x.tool, x.canRemove])).toEqual([['bot', 'write_file', false], ['space', 'shell', false]])
  expect((await a.approvals.rules.list({ spaceId })).rules.map((x) => x.tool)).toEqual(['shell'])
  await expect(b.approvals.rules.list({ botId: aBot })).rejects.toMatchObject({ code: 'NOT_FOUND' })

  await expect(c.approvals.rules.remove({ id: sr.id })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(c.approvals.rules.remove({ id: r.id })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await a.approvals.rules.remove({ id: r.id })
  await e.approvals.rules.remove({ id: sr.id })
  expect((await a.approvals.rules.list({ botId: aBot })).rules).toEqual([])
})

test('luật "Luôn cho phép" do thành viên đặt trên kết nối riêng của mình: thành viên thấy và tự xoá được; luật của người khác thì không', async () => {
  const orgId = (await a.me.get()).org.id
  // Runtime ghi luật dạng gắn tên người sở hữu khi thành viên bấm Luôn cho phép trên thẻ kết nối riêng (R14).
  const [own] = await api.deps.systemDb.insert(schema.approvalRule).values({ orgId, spaceId, botId: aBot, effect: 'allow', tool: 'use_tool', pattern: `cn-x:send@${cId}`, createdBy: cId }).returning()
  const other = await a.approvals.rules.add({ botId: aBot, effect: 'allow', tool: 'write_file', pattern: 'bao-cao' })
  const seen = await c.approvals.rules.list({ botId: aBot })
  expect(seen.canEdit).toBe(false)
  expect(seen.rules.map((x) => [x.id, x.canRemove])).toEqual([[own!.id, true], [other.id, false]])
  await expect(c.approvals.rules.remove({ id: other.id })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect(await c.approvals.rules.remove({ id: own!.id })).toEqual({ ok: true })
  // Người ngoài tổ chức: không thấy luật.
  await expect(b.approvals.rules.remove({ id: other.id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await a.approvals.rules.remove({ id: other.id })
  expect((await a.approvals.rules.list({ botId: aBot })).rules).toEqual([])
})

test('trả lời thẻ hỏi: thành viên space trả lời được, tổ chức khác không thấy bot', async () => {
  await c.human.answer({ botId: aBot, cardId: 'h1', answer: ['Theo đơn hàng'] })
  expect(runtimeCalls(api)).toContainEqual(['internal human/answer', { botId: aBot, cardId: 'h1', userId: cId, answer: ['Theo đơn hàng'] }])
  await expect(b.human.answer({ botId: aBot, cardId: 'h1', answer: 'x' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('nhật ký: quản trị space thấy mọi bot, thành viên chỉ bot mình sở hữu, người ngoài NOT_FOUND; tóm tắt được che khoá; lọc và phân trang', async () => {
  const orgId = (await a.me.get()).org.id
  const sys = api.deps.systemDb
  const [cb] = await sys.insert(schema.bot).values({ orgId, spaceId, ownerId: cId, name: 'Bot của Bảo', mascot: 'na' }).returning()
  const cBot = cb!.id
  await sys.insert(schema.thread).values([{ id: 'log-ta', orgId, spaceId, botId: aBot }, { id: 'log-tc', orgId, spaceId, botId: cBot }])
  await sys.insert(schema.run).values([{ id: 'log-ra', orgId, spaceId, threadId: 'log-ta', botId: aBot }, { id: 'log-rc', orgId, spaceId, threadId: 'log-tc', botId: cBot }])
  // Khoá giả theo mẫu GitHub, sinh trong test.
  const fake = `ghp_${randomBytes(18).toString('hex')}`
  const put = (botId: string, runId: string, i: number, o: { verdict?: 'allow' | 'deny' | 'ask'; summary?: string } = {}) => sys.transaction(async (tx) => {
    const r = await recordDecision(tx, api.deps.env.masterKey, { spaceId, botId, runId, toolCallId: `log-${i}`, tool: 'shell', summary: o.summary ?? `lệnh ${i}`, verdict: o.verdict ?? 'allow', source: 'rule', reason: i === 0 ? `có khoá ${fake}` : null })
    await tx.update(schema.approvalDecision).set({ createdAt: new Date(Date.UTC(2026, 10, 1) + i * 1000) }).where(eq(schema.approvalDecision.id, r.id))
  })
  await put(cBot, 'log-rc', 0, { summary: `git push https://${fake}@github.com/x/y`, verdict: 'deny' })
  for (let i = 1; i <= 54; i++) await put(aBot, 'log-ra', i, { verdict: i % 2 ? 'allow' : 'ask' })

  // Thành viên c chỉ thấy bot mình sở hữu.
  const mine = await c.approvals.log.list({ spaceId })
  expect(mine.bots).toEqual([{ id: cBot, name: 'Bot của Bảo', mascot: 'na' }])
  expect(mine.items).toHaveLength(1)
  expect(mine.items[0]).toMatchObject({ botId: cBot, botName: 'Bot của Bảo', botMascot: 'na', tool: 'shell', verdict: 'deny', source: 'rule', decidedByName: null })
  expect(mine.items[0]!.summary).not.toContain(fake)
  expect(mine.items[0]!.summary).toContain('[khoá bị che')
  expect(mine.items[0]!.reason).not.toContain(fake)
  expect(mine.next).toBeNull()
  await expect(c.approvals.log.list({ spaceId, botId: aBot })).rejects.toMatchObject({ code: 'FORBIDDEN' })

  // Quản trị space (e) và owner (a) thấy cả hai bot.
  const all = await e.approvals.log.list({ spaceId })
  expect(all.bots.map((x) => x.id).sort()).toEqual([aBot, cBot].sort())
  expect(all.items).toHaveLength(50)
  expect(all.items[0]!.summary).toBe('lệnh 54')
  expect(all.next).not.toBeNull()
  const page2 = await e.approvals.log.list({ spaceId, cursor: all.next! })
  expect(page2.items.map((x) => x.summary)).toEqual(['lệnh 4', 'lệnh 3', 'lệnh 2', 'lệnh 1', `git push https://[khoá bị che · ${fake.length} ký tự]@github.com/x/y`])
  expect(page2.next).toBeNull()
  expect(new Set([...all.items, ...page2.items].map((x) => x.id)).size).toBe(55)
  expect((await a.approvals.log.list({ spaceId, botId: cBot })).items).toHaveLength(1)

  // Lọc kết quả.
  const asks = await a.approvals.log.list({ spaceId, verdict: 'ask' })
  expect(asks.items).toHaveLength(27)
  expect(asks.items.every((x) => x.verdict === 'ask' && x.botId === aBot)).toBe(true)
  expect((await a.approvals.log.list({ spaceId, verdict: 'deny' })).items.map((x) => x.botId)).toEqual([cBot])

  // Người ngoài tổ chức, cursor hỏng.
  await expect(b.approvals.log.list({ spaceId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(e.approvals.log.list({ spaceId, cursor: 'khong-phai-cursor' })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
})

test('nhật ký: thành viên không sở hữu bot nào nhận danh sách rỗng; cursor của space khác không đọc được gì', async () => {
  const other = (await a.spaces.create({ name: 'Phòng riêng' })).id
  expect(await c.approvals.log.list({ spaceId }).then((r) => r.items.length)).toBe(1)
  expect(await a.approvals.log.list({ spaceId: other })).toEqual({ items: [], next: null, bots: [] })
  const first = await a.approvals.log.list({ spaceId })
  // Cursor lấy từ space này, dùng ở space khác: vẫn chỉ đọc space khác (rỗng).
  expect((await a.approvals.log.list({ spaceId: other, cursor: first.next! })).items).toEqual([])
  // c không phải thành viên space kia.
  await expect(c.approvals.log.list({ spaceId: other })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  // Thành viên space chưa sở hữu bot nào (bot đã xoá hẳn thì không tính).
  await api.deps.systemDb.update(schema.bot).set({ archivedAt: new Date(), deletedAt: new Date() }).where(eq(schema.bot.ownerId, cId))
  expect(await c.approvals.log.list({ spaceId })).toEqual({ items: [], next: null, bots: [] })
})

test('nhật ký: giá trị bí mật của space bị che ở mọi dạng (thường, base64, URL-encoded); giá trị dưới 4 ký tự bỏ qua', async () => {
  const sys = api.deps.systemDb, master = api.deps.env.masterKey
  // Giá trị giả sinh trong test.
  const val = `mk-${randomBytes(9).toString('hex')}/+?`
  await sys.transaction((tx) => putSecret(tx, master, { spaceId, name: 'kho/mat-khau', value: val, createdBy: aId }))
  const b64 = Buffer.from(val).toString('base64')
  await sys.transaction(async (tx) => {
    const r = await recordDecision(tx, master, { spaceId, botId: aBot, runId: 'log-ra', toolCallId: 'log-secret', tool: 'shell', summary: `login ${val} && echo ${b64} abc`, verdict: 'deny', source: 'rule', reason: `q=${encodeURIComponent(val)}` })
    await tx.update(schema.approvalDecision).set({ createdAt: new Date(Date.UTC(2026, 10, 2)) }).where(eq(schema.approvalDecision.id, r.id))
  })
  const [top] = (await a.approvals.log.list({ spaceId })).items
  expect(top!.summary).toBe('login [bí mật: kho/mat-khau] && echo [bí mật: kho/mat-khau] abc')
  expect(top!.reason).toBe('q=[bí mật: kho/mat-khau]')
  // Kho không nhận giá trị dưới 4 ký tự; bộ che cũng bỏ qua nếu gặp.
  expect(secretValueRedactor([{ name: 'ngan', value: 'abc' }])('abc abcd')).toBe('abc abcd')
})

test('bộ che nhật ký: phần base64 ổn định, URL-encode dùng +, dạng thoát JSON', () => {
  // Giá trị giả sinh trong test.
  const val = `pw ${randomBytes(6).toString('hex')} "x"\\yz`
  const hide = secretValueRedactor([{ name: 'kho/gia', value: val }])
  const buf = Buffer.from(val)
  const stable = buf.subarray(0, buf.length - (buf.length % 3))
  // `echo $X | base64` có thêm xuống dòng sau giá trị: chỉ phần khối 3 byte đầy đủ còn giống.
  const piped = Buffer.from(`${val}\n`).toString('base64')
  expect(piped.startsWith(stable.toString('base64'))).toBe(true)
  expect(hide(`out=${piped}`)).toContain('[bí mật: kho/gia]')
  expect(hide(`u=${Buffer.from(`${val}\n`).toString('base64url')}`)).toContain('[bí mật: kho/gia]')
  expect(hide(`q=${encodeURIComponent(val).replace(/%20/g, '+')}&z=1`)).toBe('q=[bí mật: kho/gia]&z=1')
  expect(hide(JSON.stringify({ password: val }))).toBe('{"password":"[bí mật: kho/gia]"}')
})
