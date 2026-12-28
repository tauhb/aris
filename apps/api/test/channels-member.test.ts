// GĐ 6E1: chế độ Thành viên (Slack/Lark) — route nội bộ cho apps/channels và thủ tục kênh mới.
import { and, eq, inArray } from 'drizzle-orm'
import { expect, test } from 'vitest'
import { schema } from '@aris/db'
import { internalApp } from '../src/internal.ts'
import { setupChannels as baseSetup } from './channels-setup.ts'
import { seedCredential } from './helpers.ts'

const SECRET = 's'.repeat(40)

/** Bot của kênh cần model dùng được để lượt chạy được tạo. */
async function setupChannels() {
  const s = await baseSetup()
  await seedCredential(s.api, { id: 'c', orgId: s.orgId, ownerId: s.lanId, models: ['m'] })
  await s.api.deps.systemDb.update(schema.bot).set({ modelProvider: 'c', modelId: 'm' }).where(eq(schema.bot.id, s.botId))
  /** Kênh Slack chế độ Thành viên, tài khoản Slack U-<tên> đã gắn với từng người. */
  const memberChannel = async (id: string, people: Array<[string, string]>) => {
    await s.seedChannel(id, 'slack', { audience: 'member' })
    for (const [ext, userId] of people) await s.api.deps.systemDb.insert(schema.channelMemberLink).values({ channelId: id, externalUserId: ext, userId, orgId: s.orgId, email: `${ext}@anphat.vn` })
    return id
  }
  return { ...s, memberChannel, app: internalApp(s.api.deps, { secret: SECRET }) }
}
type S = Awaited<ReturnType<typeof setupChannels>>
const post = (s: S, path: string, body: unknown, secret = SECRET) =>
  s.app.request(`http://127.0.0.1${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-aris-internal': secret }, body: JSON.stringify(body) })
const calls = (s: S) => (s.api.deps.runtime as unknown as { calls: unknown[] }).calls
/** Lượt chạy từ kênh (apps/channels ghi channel_member_run sau khi gửi tin). */
async function memberRun(s: S, channelId: string, ext: string, userId: string, r: { runId: string; threadId: string; botId: string }) {
  const ctId = `ct-${ext}-${channelId}`
  await s.api.deps.systemDb.insert(schema.channelThread).values({ id: ctId, orgId: s.orgId, channelId, kind: 'direct', externalId: ext, botId: r.botId, state: 'bot', lastMessageAt: new Date() }).onConflictDoNothing()
  await s.api.deps.systemDb.insert(schema.channelMemberRun).values({ runId: r.runId, orgId: s.orgId, channelId, channelThreadId: ctId, userId, externalUserId: ext, arisThreadId: r.threadId, botId: r.botId, afterSeq: 0 })
}

test('internalApp: secret ngắn hơn 32 ký tự thì từ chối dựng; thân quá 128 KB bị chặn', async () => {
  const s = await setupChannels()
  expect(() => internalApp(s.api.deps, { secret: 'ngan' })).toThrow('ARIS_INTERNAL_SECRET cần ít nhất 32 ký tự')
  expect((await s.app.request('http://127.0.0.1/health')).status).toBe(200)
  expect((await post(s, '/internal/member/message', { text: 'x'.repeat(140 * 1024) })).status).toBe(413)
  await s.api.close()
})

test('member/message: chạy lượt trong thread riêng của chính người nhắn (không phải người nối), tin có via slack; runtime nhận khoá phiên của người đó', async () => {
  const s = await setupChannels(); const id = await s.memberChannel('sl1', [['U-minh', s.minhId]])
  const r = await post(s, '/internal/member/message', { channelId: id, externalUserId: 'U-minh', userId: s.minhId, channelThreadId: 'ct-1', text: 'tóm tắt doanh số', clientNonce: 'sl1:1.1', via: 'slack' })
  expect(r.status).toBe(200)
  const body = await r.json()
  const [th] = await s.api.deps.systemDb.select().from(schema.thread).where(eq(schema.thread.id, body.threadId))
  expect(th).toMatchObject({ userId: s.minhId, botId: s.botId, kind: 'bot' })
  const hist = await s.minh.threads.history({ botId: s.botId })
  expect(hist.messages.at(-1)).toMatchObject({ role: 'user', via: 'slack', authorId: s.minhId })
  expect((await s.lan.threads.history({ botId: s.botId })).messages.some((m) => m.via === 'slack')).toBe(false)
  expect(calls(s).at(-1)).toEqual(['prompt', expect.objectContaining({ botId: expect.stringContaining(s.botId), runId: body.runId, text: 'tóm tắt doanh số' })])
  expect(body.eventSeq).toBeGreaterThan(0)
  expect(body).toMatchObject({ botId: s.botId, duplicate: false })
  // Gửi lại cùng clientNonce: không tạo lượt mới.
  const again = await (await post(s, '/internal/member/message', { channelId: id, externalUserId: 'U-minh', userId: s.minhId, channelThreadId: 'ct-1', text: 'tóm tắt doanh số', clientNonce: 'sl1:1.1', via: 'slack' })).json()
  expect(again).toMatchObject({ runId: body.runId, threadId: body.threadId, duplicate: true })
  await s.api.close()
})

test('member/message: kênh Telegram Thành viên (nối bằng mã) chạy lượt, tin có via telegram; via không khớp loại kênh bị từ chối', async () => {
  const s = await setupChannels()
  const id = await s.seedChannel('tg-m', 'telegram', { audience: 'member' })
  await s.api.deps.systemDb.insert(schema.channelMemberLink).values({ channelId: id, externalUserId: '555', userId: s.minhId, orgId: s.orgId, email: '' })
  const send = (via: string) => post(s, '/internal/member/message', { channelId: id, externalUserId: '555', userId: s.minhId, channelThreadId: 'ct-tg', text: 'chào Tín', clientNonce: `tg-m:${via}`, via })
  expect((await send('slack')).status).toBe(400)
  const r = await send('telegram')
  expect(r.status).toBe(200)
  expect((await s.minh.threads.history({ botId: s.botId })).messages.at(-1)).toMatchObject({ role: 'user', via: 'telegram', authorId: s.minhId })
  await s.api.close()
})

test('member/message: giả danh (userId khác người đã gắn), chưa gắn, không ở space → NOT_MEMBER; kênh guest, telegram, mất kết nối, sai secret → từ chối; bot CLI, bot khác space → NO_BOT', async () => {
  const s = await setupChannels(); const id = await s.memberChannel('sl2', [['U-minh', s.minhId], ['U-quan', s.quanId], ['U-thao', s.thaoId]])
  const send = (b: Record<string, unknown>, secret?: string) => post(s, '/internal/member/message', { channelId: id, externalUserId: 'U-minh', userId: s.minhId, channelThreadId: 'ct-2', text: 'x', clientNonce: crypto.randomUUID(), via: 'slack', ...b }, secret)
  // Tài khoản Slack của Minh mà nói là Lan (người nối, chủ bot): không chạy bằng quyền Lan.
  expect(await (await send({ userId: s.lanId })).json()).toMatchObject({ code: 'NOT_MEMBER' })
  expect(await (await send({ externalUserId: 'U-la' })).json()).toMatchObject({ code: 'NOT_MEMBER' })
  expect(await (await send({ externalUserId: 'U-quan', userId: s.quanId })).json()).toMatchObject({ code: 'NOT_MEMBER' })
  const g = await s.seedChannel('sl3', 'slack')
  expect((await send({ channelId: g })).status).toBe(404)
  const tg = await s.seedChannel('tg9')
  expect((await send({ channelId: tg })).status).toBe(404)
  expect((await send({}, 'sai-secret')).status).toBe(403)
  expect((await send({ via: 'zalo' })).status).toBe(400)
  expect((await send({ externalUserId: undefined })).status).toBe(400)
  expect((await send({ channelThreadId: undefined })).status).toBe(400)
  for (const status of ['disconnected', 'kicked']) {
    await s.api.deps.systemDb.update(schema.channel).set({ status }).where(eq(schema.channel.id, id))
    expect((await send({})).status).toBe(404)
  }
  await s.api.deps.systemDb.update(schema.channel).set({ status: 'connected', defaultBotId: s.cliBotId }).where(eq(schema.channel.id, id))
  expect(await (await send({})).json()).toMatchObject({ code: 'NO_BOT' })
  // Bot mặc định đã sang space khác.
  const kho = (await s.lan.spaces.create({ name: 'Kho' })).id
  const other = (await s.lan.bots.create({ spaceId: kho, name: 'Kho bot', mascot: 'lam' })).id
  await s.api.deps.systemDb.update(schema.channel).set({ defaultBotId: other }).where(eq(schema.channel.id, id))
  expect(await (await send({})).json()).toMatchObject({ code: 'NO_BOT' })
  // Rời space thì không còn chạy được bằng quyền người đó, dù link còn.
  await s.api.deps.systemDb.update(schema.channel).set({ defaultBotId: s.botId }).where(eq(schema.channel.id, id))
  await s.api.deps.systemDb.delete(schema.spaceMember).where(eq(schema.spaceMember.userId, s.thaoId))
  expect(await (await send({ externalUserId: 'U-thao', userId: s.thaoId })).json()).toMatchObject({ code: 'NOT_MEMBER' })
  await s.api.close()
})

test('member/answer: chỉ thẻ của lượt chạy từ kênh của chính người đó; runtime nhận personOnly (không duyệt thay) và botId', async () => {
  const s = await setupChannels(); const id = await s.memberChannel('sl4', [['U-minh', s.minhId], ['U-lan', s.lanId]])
  const sent = await (await post(s, '/internal/member/message', { channelId: id, externalUserId: 'U-minh', userId: s.minhId, channelThreadId: 'ct-U-minh-sl4', text: 'làm báo cáo', clientNonce: 'n1', via: 'slack' })).json()
  await memberRun(s, id, 'U-minh', s.minhId, { runId: sent.runId, threadId: sent.threadId, botId: s.botId })
  const answer = (b: Record<string, unknown>) => post(s, '/internal/member/answer', { channelId: id, externalUserId: 'U-minh', userId: s.minhId, botId: s.botId, runId: sent.runId, ...b })
  expect((await answer({ cardId: 'k1', kind: 'approval', decision: 'once' })).status).toBe(200)
  expect((await answer({ cardId: 'k2', kind: 'ask', answer: 'Bản A' })).status).toBe(200)
  // Bản noop runtime ghi `internal <đường dẫn>` thành một phần tử.
  expect(calls(s).slice(-2)).toEqual([
    ['internal approvals/answer', { botId: s.botId, cardId: 'k1', userId: s.minhId, decision: 'once', personOnly: true }],
    ['internal human/answer', { botId: s.botId, cardId: 'k2', userId: s.minhId, answer: 'Bản A', personOnly: true }],
  ])
  const before = calls(s).length
  expect((await answer({ cardId: 'k3', kind: 'approval', decision: 'always' })).status).toBe(400)
  // Lan (chủ bot, người nối) bấm qua kênh thẻ trong lượt của Minh: lượt không phải của Lan → từ chối, không tới runtime.
  expect((await answer({ externalUserId: 'U-lan', userId: s.lanId, cardId: 'k4', kind: 'approval', decision: 'once' })).status).toBe(404)
  // Lượt không chạy từ kênh này, sai bot, thiếu runId → từ chối.
  expect((await answer({ runId: 'khong-co', cardId: 'k5', kind: 'approval', decision: 'once' })).status).toBe(404)
  expect((await answer({ botId: s.cliBotId, cardId: 'k6', kind: 'approval', decision: 'once' })).status).toBe(404)
  expect((await answer({ runId: undefined, cardId: 'k7', kind: 'approval', decision: 'once' })).status).toBe(400)
  expect(calls(s).length).toBe(before)
  await s.api.close()
})

test('web và Slack dùng chung thread riêng: tin web không lái lượt chạy từ kênh (kể cả trước khi có channel_member_run), xếp lượt chờ; câu trả lời web không bao giờ relay ra kênh', async () => {
  const s = await setupChannels(); const id = await s.memberChannel('sl7', [['U-minh', s.minhId]])
  const R = schema.run
  const status = async (runId: string) => (await s.api.deps.systemDb.select({ status: R.status }).from(R).where(eq(R.id, runId)))[0]!.status
  const done = (runId: string) => s.api.deps.systemDb.update(R).set({ status: 'completed' }).where(eq(R.id, runId))
  const slack = async (b: Record<string, unknown> = {}) => (await post(s, '/internal/member/message', { channelId: id, externalUserId: 'U-minh', userId: s.minhId, channelThreadId: 'ct-U-minh-sl7', text: 'báo cáo', clientNonce: crypto.randomUUID(), via: 'slack', ...b })).json()
  const prompts = () => calls(s).filter((c) => (c as unknown[])[0] === 'prompt').map((c) => (c as [string, { runId: string; mode: string }])[1])
  // 1) Lượt từ Slack đang chạy, apps/channels CHƯA kịp ghi channel_member_run: tin web vẫn không lái (nhận ra bằng tin có via).
  const a = await slack()
  const w1 = await s.minh.threads.send({ botId: s.botId, text: 'trên web', clientNonce: crypto.randomUUID() })
  expect(w1.runId).not.toBe(a.runId)
  expect(w1.mode).toBe('followup')
  expect(prompts().at(-1)).toMatchObject({ runId: w1.runId, mode: 'queue' })
  expect(await status(w1.runId)).toBe('waiting')
  // Lượt web không có channel_member_run: relay không bao giờ đẩy nó ra kênh.
  expect(await s.api.deps.systemDb.select().from(schema.channelMemberRun).where(eq(schema.channelMemberRun.runId, w1.runId))).toEqual([])
  // 2) Có channel_member_run rồi: tin web vẫn không lái.
  await memberRun(s, id, 'U-minh', s.minhId, { runId: a.runId, threadId: a.threadId, botId: s.botId })
  const w2 = await s.minh.threads.send({ botId: s.botId, text: 'web lần hai', clientNonce: crypto.randomUUID() })
  expect(w2.runId).not.toBe(a.runId)
  expect(prompts().at(-1)).toMatchObject({ runId: w2.runId, mode: 'queue' })
  // 3) Tin Slack cùng hội thoại vào lượt Slack đang chạy: lái như cũ.
  const a2 = await slack()
  expect(a2.runId).toBe(a.runId)
  expect(prompts().at(-1)).toMatchObject({ runId: a.runId, mode: 'steer' })
  // 4) Tin Slack từ hội thoại khác (nhóm) hay tài khoản khác: không lái lượt đang chạy (không đổi đích).
  const g = await slack({ channelThreadId: 'ct-nhom' })
  expect(g.runId).not.toBe(a.runId)
  expect(prompts().at(-1)).toMatchObject({ runId: g.runId, mode: 'queue' })
  for (const r of [a.runId, w1.runId, w2.runId, g.runId]) await done(r)
  // 5) Không có lượt nào chạy: tin web là lượt mới bình thường; web nhắn tiếp thì lái lượt web.
  const w3 = await s.minh.threads.send({ botId: s.botId, text: 'web', clientNonce: crypto.randomUUID() })
  expect(prompts().at(-1)).toMatchObject({ runId: w3.runId, mode: 'followup' })
  expect(await status(w3.runId)).toBe('queued')
  const w4 = await s.minh.threads.send({ botId: s.botId, text: 'web nữa', clientNonce: crypto.randomUUID() })
  expect(w4).toMatchObject({ runId: w3.runId, mode: 'steer' })
  // 6) Lượt web đang chạy: tin Slack không lái vào (lượt web không đổi đích), xếp lượt chờ riêng.
  const b = await slack()
  expect(b.runId).not.toBe(w3.runId)
  expect(prompts().at(-1)).toMatchObject({ runId: b.runId, mode: 'queue' })
  expect(await status(b.runId)).toBe('waiting')
  await s.api.close()
})

test('review T6 vòng 2: tin web và tin Slack (và tin riêng + nhóm của cùng người) tới cùng lúc: khoá thread, đúng một lượt chạy, lượt kia xếp hàng; lượt web không bao giờ trùng lượt kênh', async () => {
  const s = await setupChannels(); const id = await s.memberChannel('sl8', [['U-minh', s.minhId]])
  const R = schema.run
  const slack = async (ct: string) => (await post(s, '/internal/member/message', { channelId: id, externalUserId: 'U-minh', userId: s.minhId, channelThreadId: ct, text: 'x', clientNonce: crypto.randomUUID(), via: 'slack' })).json() as Promise<{ runId: string; threadId: string }>
  const promptOf = (runId: string) => calls(s).filter((c) => (c as unknown[])[0] === 'prompt').map((c) => (c as [string, { runId: string; mode: string }])[1]).filter((p) => p.runId === runId).map((p) => p.mode)
  const reset = async () => { await s.api.deps.systemDb.update(R).set({ status: 'completed' }).where(inArray(R.status, ['queued', 'running', 'waiting'])) }
  for (let i = 0; i < 6; i++) {
    const [w, g] = await Promise.all([s.minh.threads.send({ botId: s.botId, text: `web ${i}`, clientNonce: crypto.randomUUID() }), slack('ct-nhom')])
    expect(w.runId).not.toBe(g.runId)
    expect([...promptOf(w.runId), ...promptOf(g.runId)].sort()).toEqual(['followup', 'queue'])
    await reset()
    const [d, g2] = await Promise.all([slack('ct-rieng'), slack('ct-nhom')])
    expect(d.runId).not.toBe(g2.runId)
    expect([...promptOf(d.runId), ...promptOf(g2.runId)].sort()).toEqual(['followup', 'queue'])
    await reset()
  }
  await s.api.close()
})

test('review T6 vòng 2: runtime không nhận lời xếp hàng → lượt waiting thành failed kèm run.failed; Dừng huỷ lượt đang xếp hàng của thread', async () => {
  const s = await setupChannels(); const id = await s.memberChannel('sl9', [['U-minh', s.minhId]])
  const R = schema.run
  const a = await (await post(s, '/internal/member/message', { channelId: id, externalUserId: 'U-minh', userId: s.minhId, channelThreadId: 'ct-1', text: 'x', clientNonce: crypto.randomUUID(), via: 'slack' })).json()
  const rt = s.api.deps.runtime as unknown as { prompt: (p: { mode: string }) => Promise<void> }
  const orig = rt.prompt
  rt.prompt = async (p) => { if (p.mode === 'queue') throw new Error('runtime tắt'); return orig(p) }
  await expect(s.minh.threads.send({ botId: s.botId, text: 'web', clientNonce: crypto.randomUUID() })).rejects.toBeTruthy()
  rt.prompt = orig
  const failed = await s.api.deps.systemDb.select().from(R).where(and(eq(R.threadId, a.threadId), eq(R.status, 'failed')))
  expect(failed).toEqual([expect.objectContaining({ error: { message: 'Không xếp được lượt cho bot, hãy gửi lại' } })])
  const evs = await s.api.deps.systemDb.select({ type: schema.event.type }).from(schema.event).where(eq(schema.event.runId, failed[0]!.id))
  expect(evs.map((e) => e.type)).toContain('run.failed')
  // Dừng: lượt web đang xếp hàng sau lượt Slack bị huỷ.
  const w = await s.minh.threads.send({ botId: s.botId, text: 'web 2', clientNonce: crypto.randomUUID() })
  expect((await s.api.deps.systemDb.select().from(R).where(eq(R.id, w.runId)))[0]!.status).toBe('waiting')
  // Lượt routine xếp hàng cùng thread: Dừng không đụng (Scheduler tự kết thúc).
  const f = failed[0]!
  await s.api.deps.systemDb.insert(R).values({ id: 'r-routine-cho', orgId: f.orgId, spaceId: f.spaceId, threadId: f.threadId, botId: f.botId, status: 'waiting', trigger: 'routine' })
  expect(await s.minh.threads.stop({ botId: s.botId })).toEqual({ stopped: true })
  expect((await s.api.deps.systemDb.select().from(R).where(eq(R.id, w.runId)))[0]!.status).toBe('cancelled')
  expect((await s.api.deps.systemDb.select().from(R).where(eq(R.id, 'r-routine-cho')))[0]!.status).toBe('waiting')
  await s.api.close()
})

test('RPC: chỉ người nối đổi Người nhắn là; Messenger không đổi được, Telegram đổi được (quản trị); người trực không gỡ gắn; người nối thấy danh sách Đã gắn', async () => {
  const s = await setupChannels(); const id = await s.seedChannel('sl5', 'slack')
  await s.api.deps.systemDb.insert(schema.channelMember).values({ channelId: id, userId: s.minhId, orgId: s.orgId, addedBy: s.lanId })
  await expect(s.minh.channels.update({ channelId: id, patch: { audience: 'member' } })).rejects.toMatchObject({ message: 'Chỉ người nối kênh sửa được' })
  // Bật chế độ Thành viên: người nối phải là quản trị công ty.
  await expect(s.lan.channels.update({ channelId: id, patch: { audience: 'member' } })).rejects.toMatchObject({ code: 'FORBIDDEN', message: 'Chỉ quản trị công ty mới bật được chế độ Thành viên' })
  const lanRole = (role: string) => s.api.deps.systemDb.update(schema.member).set({ role }).where(eq(schema.member.userId, s.lanId))
  await lanRole('admin')
  expect((await s.lan.channels.update({ channelId: id, patch: { audience: 'member' } })).audience).toBe('member')
  const ms = await s.seedChannel('ms1', 'messenger')
  await expect(s.lan.channels.update({ channelId: ms, patch: { audience: 'member' } })).rejects.toMatchObject({ message: 'Chỉ Slack, Lark, Telegram và Zalo có chế độ Thành viên.' })
  const tg = await s.seedChannel('tg1')
  expect((await s.lan.channels.update({ channelId: tg, patch: { audience: 'member' } })).audience).toBe('member')
  // Về Khách: người nối làm được dù không còn là quản trị.
  await lanRole('member')
  expect((await s.lan.channels.update({ channelId: id, patch: { audience: 'guest' } })).audience).toBe('guest')
  await expect(s.lan.channels.update({ channelId: id, patch: { audience: 'member' } })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  // Nhật ký quản trị: mỗi lần đổi ghi trước/sau.
  const audits = await s.api.deps.systemDb.select().from(schema.auditEvent).where(eq(schema.auditEvent.targetId, id))
  expect(audits.map((a) => [a.action, a.actorUserId, a.detail])).toEqual([
    ['channel.audience', s.lanId, { before: 'guest', after: 'member' }], ['channel.audience', s.lanId, { before: 'member', after: 'guest' }],
  ])
  await s.api.deps.systemDb.insert(schema.channelMemberLink).values({ channelId: id, externalUserId: 'U-minh', userId: s.minhId, orgId: s.orgId, email: 'minh@anphat.vn' })
  await s.api.deps.systemDb.insert(schema.channelMemberLink).values({ channelId: id, externalUserId: 'U-thao', userId: s.thaoId, orgId: s.orgId, email: 'thao@anphat.vn' })
  expect((await s.lan.channels.get({ channelId: id })).links).toEqual([
    expect.objectContaining({ userId: s.minhId, name: 'Minh', email: 'minh@anphat.vn' }), expect.objectContaining({ userId: s.thaoId, name: 'Thảo' }),
  ])
  expect(await s.lan.channels.memberLinks({ channelId: id })).toHaveLength(2)
  // Người trực chỉ thấy dòng của mình, không xem được danh sách đầy đủ.
  expect((await s.minh.channels.get({ channelId: id })).links.map((l) => l.userId)).toEqual([s.minhId])
  await expect(s.minh.channels.memberLinks({ channelId: id })).rejects.toMatchObject({ message: 'Chỉ người nối kênh sửa được' })
  await expect(s.minh.channels.unlinkMember({ channelId: id, externalUserId: 'U-minh' })).rejects.toMatchObject({ message: 'Chỉ người nối kênh sửa được' })
  await s.lan.channels.unlinkMember({ channelId: id, externalUserId: 'U-minh' })
  await expect(s.lan.channels.unlinkMember({ channelId: id, externalUserId: 'U-minh' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect((await s.lan.channels.get({ channelId: id })).links.map((l) => l.userId)).toEqual([s.thaoId])
  await s.api.close()
})

test('connect: chuyển token tới apps/channels, không lưu/không trả token; nối lại chỉ người nối', async () => {
  const s = await setupChannels()
  const r = await s.lan.channels.connect({ kind: 'slack', botId: s.botId, botToken: 'xoxb-1-aaaaaaaaaaaa', appToken: 'xapp-1-bbbbbbbbbbbb' })
  expect(s.ch.calls.at(-1)).toEqual(['connectApp', expect.objectContaining({ kind: 'slack', ownerId: s.lanId, spaceId: s.spaceId, orgId: s.orgId, botId: s.botId, botToken: 'xoxb-1-aaaaaaaaaaaa' })])
  expect(JSON.stringify(r)).not.toContain('xoxb')
  await expect(s.minh.channels.connect({ kind: 'slack', channelId: r.channelId, botToken: 'xoxb-1-aaaaaaaaaaaa', appToken: 'xapp-1-bbbbbbbbbbbb' })).rejects.toBeTruthy()
  // Nối lại: người nối, cùng loại kênh; khác loại thì từ chối.
  const id = await s.seedChannel('sl6', 'slack')
  await s.lan.channels.connect({ kind: 'slack', channelId: id, botToken: 'xoxb-2-aaaaaaaaaaaa', appToken: 'xapp-2-bbbbbbbbbbbb' })
  expect(s.ch.calls.at(-1)).toEqual(['connectApp', { kind: 'slack', ownerId: s.lanId, channelId: id, botToken: 'xoxb-2-aaaaaaaaaaaa', appToken: 'xapp-2-bbbbbbbbbbbb' }])
  await expect(s.lan.channels.connect({ kind: 'zalo_bot', channelId: id, token: 'z'.repeat(30) })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  // Bot CLI không trả lời được.
  await expect(s.lan.channels.connect({ kind: 'zalo_bot', botId: s.cliBotId, token: 'z'.repeat(30) })).rejects.toMatchObject({ message: 'Bot chạy bằng CLI không trả lời khách được' })
  await s.api.close()
})

test('6E3: lượt phòng Thành viên — chỉ chủ phòng của đúng phòng, đã nhận, hội thoại thuộc phòng; sai thì NOT_FOUND / NOT_ACCEPTED', async () => {
  const s = await setupChannels()
  const id = await s.memberChannel('slr', [['U-minh', s.minhId], ['U-lan', s.lanId]])
  await s.api.deps.systemDb.insert(schema.channelThread).values({ id: 'gr-1', orgId: s.orgId, channelId: id, kind: 'group', externalId: 'C-kd', title: '#kinh-doanh', botId: s.botId, state: 'bot' })
  await s.api.deps.systemDb.insert(schema.channelRoom).values({ id: 'room-1', orgId: s.orgId, spaceId: s.spaceId, platform: 'slack', externalId: 'T1:C-kd', audience: 'member', title: '#kinh-doanh', primaryChannelId: id, ownerId: s.minhId })
  await s.api.deps.systemDb.update(schema.channelThread).set({ roomId: 'room-1' }).where(eq(schema.channelThread.id, 'gr-1'))
  const body = (userId: string, ext: string, extra: Record<string, unknown> = {}) => ({ channelId: id, externalUserId: ext, userId, channelThreadId: 'gr-1', text: '[Tin trong nhóm #kinh-doanh, không nhắc bạn.]\n\nLan: chào', clientNonce: `slr:${ext}:${Math.random()}`, via: 'slack', roomId: 'room-1', ...extra })
  // Chủ phòng chưa tự nhận: không chạy lượt phòng; nhắc tên (không roomId) vẫn chạy như 6E1.
  expect(await (await post(s, '/internal/member/message', body(s.minhId, 'U-minh'))).json()).toEqual({ code: 'NOT_ACCEPTED' })
  await s.api.deps.systemDb.update(schema.channelRoom).set({ ownerAcceptedAt: new Date() }).where(eq(schema.channelRoom.id, 'room-1'))
  const ok = await post(s, '/internal/member/message', body(s.minhId, 'U-minh'))
  expect(ok.status).toBe(200)
  // Lượt phòng: thread phòng riêng (kind 'room', của chủ phòng với bot), trigger riêng, nhiễm, sàn Hỏi; khoá phiên `<bot>+<thread phòng>`.
  const { runId, threadId } = await ok.json() as { runId: string; threadId: string }
  const [rt] = await s.api.deps.systemDb.select().from(schema.thread).where(eq(schema.thread.id, threadId))
  expect(rt).toMatchObject({ kind: 'room', roomId: 'room-1', userId: s.minhId, botId: s.botId })
  expect((await s.api.deps.systemDb.select().from(schema.channelRoom).where(eq(schema.channelRoom.id, 'room-1')))[0]!.arisThreadId).toBe(threadId)
  expect(calls(s).at(-1)).toEqual(['prompt', expect.objectContaining({ botId: `${s.botId}+${threadId}`, runId })])
  expect((await s.api.deps.systemDb.select().from(schema.run).where(eq(schema.run.id, runId)))[0]).toMatchObject({ trigger: 'room', tainted: true, approvalFloor: 'ask', taintSource: 'nhóm Slack/Lark' })
  // Chat riêng của Minh với bot không thấy tin nhóm.
  expect((await s.minh.threads.history({ botId: s.botId })).messages).toEqual([])
  // Tin thường của Minh (nhắc tên, 6E1): thread riêng của Minh, run người dùng như cũ.
  await s.api.deps.systemDb.update(schema.run).set({ status: 'completed' }).where(eq(schema.run.id, runId))
  const own = await (await post(s, '/internal/member/message', body(s.minhId, 'U-minh', { roomId: undefined }))).json() as { runId: string; threadId: string }
  expect(own.threadId).not.toBe(threadId)
  expect((await s.api.deps.systemDb.select().from(schema.run).where(eq(schema.run.id, own.runId)))[0]).toMatchObject({ trigger: 'user', tainted: false, approvalFloor: null })
  // Lượt 6E1 của Minh đang chạy (cùng kênh, tài khoản, hội thoại nhóm): tin phòng KHÔNG lái vào, tạo lượt riêng ở thread phòng; lượt của Minh giữ nguyên.
  await s.api.deps.systemDb.update(schema.run).set({ status: 'running' }).where(eq(schema.run.id, own.runId))
  await s.api.deps.systemDb.insert(schema.channelMemberRun).values({ runId: own.runId, orgId: s.orgId, channelId: id, channelThreadId: 'gr-1', userId: s.minhId, externalUserId: 'U-minh', arisThreadId: own.threadId, botId: s.botId, afterSeq: 0 })
  const st = await (await post(s, '/internal/member/message', body(s.minhId, 'U-minh'))).json() as { runId: string; threadId: string }
  expect(st.runId).not.toBe(own.runId)
  expect(st.threadId).toBe(threadId)
  expect((await s.api.deps.systemDb.select().from(schema.run).where(eq(schema.run.id, own.runId)))[0]).toMatchObject({ trigger: 'user', tainted: false, approvalFloor: null })
  // Ngược lại: tin web của Minh không lái vào lượt phòng đang chạy (khác thread).
  await s.api.deps.systemDb.update(schema.run).set({ status: 'completed' }).where(eq(schema.run.id, own.runId))
  await s.api.deps.systemDb.update(schema.run).set({ status: 'running' }).where(eq(schema.run.id, st.runId))
  const web = await s.minh.threads.send({ botId: s.botId, text: 'việc riêng', clientNonce: 'w-1' })
  expect(web.runId).not.toBe(st.runId)
  expect((await s.api.deps.systemDb.select({ t: schema.run.threadId }).from(schema.run).where(eq(schema.run.id, web.runId)))[0]!.t).toBe(own.threadId)
  await s.api.deps.systemDb.update(schema.run).set({ status: 'completed' }).where(eq(schema.run.id, st.runId))
  expect(await (await post(s, '/internal/member/message', body(s.lanId, 'U-lan'))).json()).toEqual({ code: 'NOT_FOUND' })
  expect(await (await post(s, '/internal/member/message', body(s.minhId, 'U-minh', { channelThreadId: 'ct-khac' }))).json()).toEqual({ code: 'NOT_FOUND' })
  expect(await (await post(s, '/internal/member/message', body(s.minhId, 'U-minh', { roomId: 'room-khac' }))).json()).toEqual({ code: 'NOT_FOUND' })
  // Kênh không còn là bot chính của phòng: không chạy bằng quyền chủ phòng.
  await s.api.deps.systemDb.update(schema.channelRoom).set({ primaryChannelId: null }).where(eq(schema.channelRoom.id, 'room-1'))
  expect(await (await post(s, '/internal/member/message', body(s.minhId, 'U-minh'))).json()).toEqual({ code: 'NOT_FOUND' })
  await s.api.deps.systemDb.update(schema.channelRoom).set({ primaryChannelId: id }).where(eq(schema.channelRoom.id, 'room-1'))
  // Bot chính trở lại đúng bot cũ, cùng chủ phòng: thread phòng theo (phòng, bot) dùng lại (6B: mỗi bot của phòng một thread phòng của chủ phòng).
  const next = await (await post(s, '/internal/member/message', body(s.minhId, 'U-minh'))).json() as { threadId: string }
  expect(next.threadId).toBe(threadId)
  // Phòng Khách: không có lượt chủ phòng.
  await s.api.deps.systemDb.update(schema.channelRoom).set({ audience: 'guest', ownerId: null }).where(eq(schema.channelRoom.id, 'room-1'))
  expect(await (await post(s, '/internal/member/message', body(s.minhId, 'U-minh'))).json()).toEqual({ code: 'NOT_FOUND' })
  await s.api.close()
})

test('6E3 Task 6B: lượt của bot được chuyển (passId) — thread phòng riêng của (phòng, bot đó), không phải chat riêng của chủ phòng; cần ghi chú chuyển lượt đúng đích', async () => {
  const s = await setupChannels()
  const maiId = (await s.lan.bots.create({ spaceId: s.spaceId, name: 'Mai', mascot: 'lam' })).id
  await s.api.deps.systemDb.update(schema.bot).set({ modelProvider: 'c', modelId: 'm' }).where(eq(schema.bot.id, maiId))
  const a = await s.memberChannel('sla', [['U-minh', s.minhId]])
  const b = await s.memberChannel('slb', [['U-minh', s.minhId]])
  await s.api.deps.systemDb.update(schema.channel).set({ defaultBotId: maiId }).where(eq(schema.channel.id, b))
  await s.api.deps.systemDb.insert(schema.channelRoom).values({ id: 'room-p', orgId: s.orgId, spaceId: s.spaceId, platform: 'slack', externalId: 'T1:C-p', audience: 'member', title: '#kinh-doanh', primaryChannelId: a, ownerId: s.minhId, ownerAcceptedAt: new Date() })
  await s.api.deps.systemDb.insert(schema.channelThread).values([
    { id: 'gp-a', orgId: s.orgId, channelId: a, kind: 'group', externalId: 'C-p', title: '#kinh-doanh', botId: s.botId, state: 'bot', roomId: 'room-p' },
    { id: 'gp-b', orgId: s.orgId, channelId: b, kind: 'group', externalId: 'C-p', title: '#kinh-doanh', botId: maiId, state: 'bot', roomId: 'room-p' },
  ])
  // Chat riêng của Minh với Mai có lịch sử riêng.
  await s.minh.threads.send({ botId: maiId, text: 'BI_MAT_RIENG_CUA_MINH', clientNonce: 'w-mai' })
  const own = (await s.minh.threads.history({ botId: maiId })).messages
  expect(own.length).toBeGreaterThan(0)
  const body = (extra: Record<string, unknown> = {}) => ({ channelId: b, externalUserId: 'U-minh', userId: s.minhId, channelThreadId: 'gp-b', text: '[Tin trong nhóm #kinh-doanh: Tín chuyển lượt cho bạn.]', clientNonce: `p:${Math.random()}`, via: 'slack', roomId: 'room-p', ...extra })
  // Không có ghi chú (hay ghi chú sai đích / không thuộc phòng): kênh không phải bot chính → NOT_FOUND.
  expect(await (await post(s, '/internal/member/message', body())).json()).toEqual({ code: 'NOT_FOUND' })
  expect(await (await post(s, '/internal/member/message', body({ passId: 'khong-co' }))).json()).toEqual({ code: 'NOT_FOUND' })
  const [wrong] = await s.api.deps.systemDb.insert(schema.channelMessage).values({ orgId: s.orgId, channelId: a, threadId: 'gp-a', direction: 'out', sender: 'system', roomId: 'room-p', targetChannelId: a }).returning()
  expect(await (await post(s, '/internal/member/message', body({ passId: wrong!.id }))).json()).toEqual({ code: 'NOT_FOUND' })
  expect(await (await post(s, '/internal/member/message', body({ passId: wrong!.id, roomId: undefined }))).json()).toEqual({ code: 'BAD_REQUEST' })
  const [note] = await s.api.deps.systemDb.insert(schema.channelMessage).values({ orgId: s.orgId, channelId: a, threadId: 'gp-a', direction: 'out', sender: 'system', roomId: 'room-p', targetChannelId: b, externalMsgId: 'pass:r-x' }).returning()
  const res = await post(s, '/internal/member/message', body({ passId: note!.id }))
  expect(res.status).toBe(200)
  const { runId, threadId, botId } = await res.json() as { runId: string; threadId: string; botId: string }
  // Review cuối: passId chỉ dùng một lần — gửi lại cùng ghi chú (nonce khác) bị từ chối.
  expect(await (await post(s, '/internal/member/message', body({ passId: note!.id }))).json()).toEqual({ code: 'NOT_FOUND' })
  expect(botId).toBe(maiId)
  const [rt] = await s.api.deps.systemDb.select().from(schema.thread).where(eq(schema.thread.id, threadId))
  expect(rt).toMatchObject({ kind: 'room', roomId: 'room-p', userId: s.minhId, botId: maiId })
  // Không phải thread chat riêng của Minh với Mai; aris_thread_id của phòng (thread bot chính) không đổi.
  const [priv] = await s.api.deps.systemDb.select({ id: schema.thread.id }).from(schema.thread).where(and(eq(schema.thread.botId, maiId), eq(schema.thread.userId, s.minhId), eq(schema.thread.kind, 'bot')))
  expect(threadId).not.toBe(priv!.id)
  expect((await s.api.deps.systemDb.select().from(schema.channelRoom).where(eq(schema.channelRoom.id, 'room-p')))[0]!.arisThreadId).toBeNull()
  expect(calls(s).at(-1)).toEqual(['prompt', expect.objectContaining({ botId: `${maiId}+${threadId}`, runId })])
  expect((await s.api.deps.systemDb.select().from(schema.run).where(eq(schema.run.id, runId)))[0]).toMatchObject({ trigger: 'room', tainted: true, approvalFloor: 'ask', threadId })
  // Chat riêng của Minh với Mai không thấy lượt được chuyển, lượt được chuyển không ở thread riêng.
  expect((await s.minh.threads.history({ botId: maiId })).messages.map((m) => m.id)).toEqual(own.map((m) => m.id))
  // Chuyển lại lần nữa (lượt khác): dùng lại thread phòng của (phòng, Mai); lượt bot chính vẫn ở thread phòng của bot chính.
  await s.api.deps.systemDb.update(schema.run).set({ status: 'completed' }).where(eq(schema.run.id, runId))
  const [note2] = await s.api.deps.systemDb.insert(schema.channelMessage).values({ orgId: s.orgId, channelId: a, threadId: 'gp-a', direction: 'out', sender: 'system', roomId: 'room-p', targetChannelId: b, externalMsgId: 'pass:r-y' }).returning()
  expect((await (await post(s, '/internal/member/message', body({ passId: note2!.id }))).json() as { threadId: string }).threadId).toBe(threadId)
  const prim = await (await post(s, '/internal/member/message', { ...body(), channelId: a, channelThreadId: 'gp-a' })).json() as { threadId: string; botId: string }
  expect(prim.botId).toBe(s.botId)
  expect(prim.threadId).not.toBe(threadId)
  // Chủ phòng chưa nhận: không chạy lượt được chuyển.
  await s.api.deps.systemDb.update(schema.channelRoom).set({ ownerAcceptedAt: null }).where(eq(schema.channelRoom.id, 'room-p'))
  const [note3] = await s.api.deps.systemDb.insert(schema.channelMessage).values({ orgId: s.orgId, channelId: a, threadId: 'gp-a', direction: 'out', sender: 'system', roomId: 'room-p', targetChannelId: b, externalMsgId: 'pass:r-z' }).returning()
  expect(await (await post(s, '/internal/member/message', body({ passId: note3!.id }))).json()).toEqual({ code: 'NOT_ACCEPTED' })
  // Chưa nhận nên ghi chú chưa bị dùng (không nhận nguyên tử trước khi qua mọi kiểm tra).
  expect((await s.api.deps.systemDb.select().from(schema.channelMessage).where(eq(schema.channelMessage.id, note3!.id)))[0]!.externalId).toBeNull()
  await s.api.close()
})
