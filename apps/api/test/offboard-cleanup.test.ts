// Gỡ người (và gỡ khỏi space): thẻ chờ của lượt riêng đóng ngay, không sang người khác; những gì còn chạy dưới tên họ ngừng theo.
import { and, eq, inArray, isNull } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { appendMessage, claimFacts, claimLibrarians, claimSources, createRoutine, gapBatch, logKbSearch, openCardsOf, readMessage, reassignLeavers, rotateRoutineKey, schema } from '@aris/db'
import { rpcClient, startTestApi, type TestApi } from './helpers.ts'

type Rpc = ReturnType<typeof rpcClient>
let api: TestApi, minh: Rpc, minhId: string, orgId: string, spaceId: string, sharedBot: string

const sys = () => api.deps.systemDb
const master = () => api.deps.env.masterKey
const daily = { kind: 'schedule', every: 'day', at: '07:00' }
let n = 0
async function join(name: string) {
  const email = `p${++n}@anphat.vn`
  await minh.members.invite({ email, role: 'member' })
  const rpc = rpcClient(api, await api.signUp(email, name))
  return { rpc, id: (await rpc.me.get()).user.id, email }
}
const thread = async (values: Partial<typeof schema.thread.$inferInsert> & { botId: string }) =>
  (await sys().insert(schema.thread).values({ orgId, spaceId, kind: 'work', ...values }).returning())[0]!.id
const run = async (botId: string, threadId: string, userId: string, status: string) =>
  (await sys().insert(schema.run).values({ orgId, spaceId, botId, threadId, userId, status, trigger: 'user', ...(status === 'parked' ? { parkReason: 'approval' as const } : {}) }).returning())[0]!.id
/** Thẻ duyệt đang chờ của một lượt: quyết định 'ask' và tin mang thẻ. */
async function card(botId: string, threadId: string, runId: string, parked: boolean, kind = 'tool-approval') {
  const id = crypto.randomUUID()
  const message = await sys().transaction((tx) => appendMessage(tx, master(), { threadId, role: 'bot', runId, blocks: [{ type: 'card', card: { kind, id, state: 'waiting', summary: 'gửi lương' } }] }))
  if (kind === 'tool-approval') await sys().insert(schema.approvalDecision).values({ id, orgId, spaceId, botId, runId, toolCallId: id, tool: 'send', summary: 'x', verdict: 'ask', source: 'mode', cardMessageId: message.id, resumable: parked, parkedAt: parked ? new Date() : null })
  return { id, messageId: message.id }
}
/** Ba lượt riêng có thẻ (đỗ, chờ, đang chạy) và một thẻ "cần bạn" không kèm quyết định. */
async function privateCards(botId: string, userId: string, kind: 'work' | 'api') {
  const th = await thread({ botId, userId, kind })
  const runs = [await run(botId, th, userId, 'parked'), await run(botId, th, userId, 'waiting'), await run(botId, th, userId, 'running')]
  const cards = [await card(botId, th, runs[0]!, true), await card(botId, th, runs[1]!, false), await card(botId, th, runs[2]!, false), await card(botId, th, runs[2]!, false, 'ask')]
  return { runs, cards }
}
async function expectClosed({ cards, runs }: Awaited<ReturnType<typeof privateCards>>) {
  const open = await sys().select().from(schema.waitingCard).where(and(inArray(schema.waitingCard.messageId, cards.map((c) => c.messageId)), isNull(schema.waitingCard.closedAt)))
  expect(open).toEqual([])
  for (const c of cards) {
    const m = await sys().transaction((tx) => readMessage(tx, master(), c.messageId))
    expect((m!.blocks[0] as unknown as { card: { state: string } }).card.state).toBe('cancelled')
  }
  const decisions = await sys().select().from(schema.approvalDecision).where(inArray(schema.approvalDecision.runId, runs))
  expect(decisions.map((d) => d.verdict)).toEqual(['deny', 'deny', 'deny'])
  const after = await sys().select().from(schema.run).where(inArray(schema.run.id, runs))
  expect(after.filter((r) => r.status === 'parked' || r.status === 'waiting')).toEqual([])
  expect(after.every((r) => r.endReason !== null || r.status === 'cancelled')).toBe(true)
}

beforeAll(async () => {
  api = await startTestApi({})
  minh = rpcClient(api, await api.signUp('minh@anphat.vn', 'Minh'))
  const me = await minh.me.get()
  minhId = me.user.id; orgId = me.org.id
  spaceId = (await minh.spaces.create({ name: 'Kho', userIds: [] })).id
  sharedBot = (await minh.bots.create({ spaceId, name: 'Kho nhập' })).id
}, 120_000)
afterAll(async () => { await api?.close() })

test('gỡ khỏi công ty: thẻ của lượt riêng đóng trong giao dịch, người khác không nhận', async () => {
  const lan = await join('Lan')
  await minh.spaces.addMembers({ spaceId, userIds: [lan.id], role: 'member' })
  const mine = await privateCards(sharedBot, lan.id, 'work')
  await minh.admin.members.remove({ userId: lan.id })
  await expectClosed(mine)
  await sys().transaction((tx) => reassignLeavers(tx))
  expect(await sys().transaction((tx) => openCardsOf(tx, minhId))).toEqual([])
})

test('gỡ khỏi một space cũng vậy, không chờ runtime', async () => {
  const hoa = await join('Hoà')
  await minh.spaces.addMembers({ spaceId, userIds: [hoa.id], role: 'member' })
  const mine = await privateCards(sharedBot, hoa.id, 'api')
  await minh.spaces.removeMember({ spaceId, userId: hoa.id })
  await expectClosed(mine)
  await sys().transaction((tx) => reassignLeavers(tx))
  expect(await sys().transaction((tx) => openCardsOf(tx, minhId))).toEqual([])
})

test('thread cũ không ghi người của bot người đi: đánh dấu dừng', async () => {
  const an = await join('An')
  await minh.spaces.addMembers({ spaceId, userIds: [an.id], role: 'member' })
  const botId = (await an.rpc.bots.create({ spaceId, name: 'Bot An' })).id
  await sys().delete(schema.thread).where(eq(schema.thread.botId, botId))
  const th = await thread({ botId, kind: 'bot' })
  const r = await run(botId, th, an.id, 'running')
  await minh.admin.members.remove({ userId: an.id, receiverId: minhId })
  expect((await sys().select().from(schema.run).where(eq(schema.run.id, r)))[0]!.endReason).toBe('stopped')
})

test('webhook bị tắt thì xoá khoá; webhook còn bật trên bot được chuyển chỉ nhắc; trang app riêng thôi công khai; Zalo cá nhân ở lại, không ai xem', async () => {
  const lan = await join('Lan 2')
  await minh.spaces.addMembers({ spaceId, userIds: [lan.id], role: 'member' })
  const botId = (await lan.rpc.bots.create({ spaceId, name: 'Bot Lan' })).id
  const [personal] = await sys().select().from(schema.space).where(and(eq(schema.space.ownerId, lan.id), eq(schema.space.isPersonal, true)))
  const [aris] = await sys().select().from(schema.bot).where(eq(schema.bot.spaceId, personal!.id))
  const hook = async (sp: string, bot: string, createdBy: string, name: string) => sys().transaction(async (tx) => {
    const id = (await createRoutine(tx, master(), { spaceId: sp, botId: bot, name, instruction: 'x', trigger: { kind: 'webhook' }, createdBy, userId: null, timezone: 'Asia/Ho_Chi_Minh' })).id
    await rotateRoutineKey(tx, master(), id)
    return id
  })
  const offMine = await hook(spaceId, botId, `user:${lan.id}`, 'Của Lan')
  const offPersonal = await hook(personal!.id, aris!.id, `bot:${aris!.id}`, 'Riêng')
  const kept = await hook(spaceId, botId, `user:${minhId}`, 'Đơn hàng mới')

  const page = async (sp: string, bot: string, key: string) => (await sys().insert(schema.appPage).values({ orgId, spaceId: sp, botId: bot, slug: key, title: key, publicKey: key }).returning())[0]!.id
  const pageMine = await page(personal!.id, aris!.id, 'khoa-rieng')
  const pageShared = await page(spaceId, botId, 'khoa-chung')

  const zalo = (await sys().insert(schema.channel).values({ orgId, spaceId, ownerId: lan.id, kind: 'zalo_personal', name: 'Zalo Lan', defaultBotId: botId, autoReplyStrangers: false, credential: 'x' }).returning())[0]!.id
  await sys().insert(schema.channelMember).values({ channelId: zalo, userId: minhId, orgId, addedBy: lan.id })
  await sys().insert(schema.modelCredential).values({ orgId, ownerId: lan.id, label: 'Khoá công ty', baseUrl: 'https://m.test', apiKey: 'x', models: ['m'] })
  const [comp] = await sys().insert(schema.computer).values({ orgId, spaceId, kind: 'private', target: 'device', provider: 'external', tokenHash: 'h' }).returning()
  await sys().insert(schema.computerDevice).values({ computerId: comp!.id, orgId, spaceId, name: 'Máy kho', os: 'linux', arch: 'x64', hostname: 'kho' })
  await sys().insert(schema.computerPairCode).values({ orgId, spaceId, userId: lan.id, target: 'device', computerId: comp!.id, codeHash: 'ch', usedAt: new Date(), expiresAt: new Date() })
  const [cn] = await sys().insert(schema.connector).values({ orgId, kind: 'mcp', label: 'M', url: 'https://mcp.test', createdBy: minhId }).returning()
  const [conn] = await sys().insert(schema.connection).values({ orgId, connectorId: cn!.id, userId: lan.id }).returning()
  const [col] = await sys().insert(schema.kbCollection).values({ orgId, spaceId, scope: 'space', name: 'Kho chung', createdBy: minhId }).returning()
  const sync = (await sys().insert(schema.kbSync).values({ orgId, collectionId: col!.id, spaceId, kind: 'drive', title: 'Drive', config: { fileId: 'f', isFolder: true, recursive: true, name: 'n' }, connectionId: conn!.id, schedule: { every: 'day', at: '07:00' }, createdBy: lan.id }).returning())[0]!.id

  const preview = await minh.admin.members.removePreview({ userId: lan.id })
  expect(preview).toMatchObject({ channels: [], closedChannels: [{ id: zalo, name: 'Zalo Lan' }], webhooks: [{ id: kept, name: 'Đơn hàng mới' }], pausedMachines: 1, companyModelKeys: 1 })
  await minh.admin.members.remove({ userId: lan.id, receiverId: minhId })

  const routineOf = async (id: string) => (await sys().select().from(schema.routine).where(eq(schema.routine.id, id)))[0]!
  for (const id of [offMine, offPersonal]) expect(await routineOf(id)).toMatchObject({ enabled: false, webhookKeyHash: null, githubSecret: null })
  expect((await routineOf(kept)).webhookKeyHash).not.toBeNull()
  const audit = (await sys().select().from(schema.auditEvent).where(and(eq(schema.auditEvent.action, 'member.remove'), eq(schema.auditEvent.targetId, lan.id))))[0]!
  expect(audit.detail).toMatchObject({ webhooks: ['Đơn hàng mới'] })

  const pageOf = async (id: string) => (await sys().select().from(schema.appPage).where(eq(schema.appPage.id, id)))[0]!
  expect((await pageOf(pageMine)).publicKey).toBeNull()
  expect((await pageOf(pageShared)).publicKey).toBe('khoa-chung')

  expect((await sys().select().from(schema.channel).where(eq(schema.channel.id, zalo)))[0]).toMatchObject({ ownerId: lan.id, status: 'disconnected', statusDetail: 'owner_removed', defaultBotId: null })
  expect(await sys().select().from(schema.channelMember).where(eq(schema.channelMember.channelId, zalo))).toEqual([])
  expect((await sys().select().from(schema.connection).where(eq(schema.connection.id, conn!.id)))[0]!.disabledBy).toBe(minhId)
  expect((await sys().select().from(schema.kbSync).where(eq(schema.kbSync.id, sync)))[0]).toMatchObject({ paused: true, lastStatus: 'needs_reauth', lastError: 'Cần nối lại Google Drive' })
})

test('lệnh tạo bot hay space tới giữa lúc gỡ: không để lại đồ đứng tên người đã đi', async () => {
  const b = await join('B')
  await minh.spaces.addMembers({ spaceId, userIds: [b.id], role: 'member' })
  let creating!: Promise<PromiseSettledResult<unknown>[]>
  // Giả lần gỡ đang dở: dòng member đã xoá trong giao dịch chưa chốt, nên bước xác thực của lệnh tạo vẫn còn thấy.
  await sys().transaction(async (tx) => {
    await tx.delete(schema.member).where(eq(schema.member.userId, b.id))
    creating = Promise.allSettled([b.rpc.bots.create({ spaceId, name: 'Muộn' }), b.rpc.spaces.create({ name: 'Space muộn', userIds: [] })])
    await new Promise((r) => setTimeout(r, 500))
  })
  expect((await creating).map((r) => r.status)).toEqual(['rejected', 'rejected'])
})

test('thẻ mở giữa lúc gỡ và lúc runtime dừng: thread chủ bot không đọc được thì ở lại với người đã đi', async () => {
  for (const [name, leave] of [['Cam', 'company'], ['Đào', 'space']] as const) {
    const p = await join(name)
    await minh.spaces.addMembers({ spaceId, userIds: [p.id], role: 'member' })
    const hidden = await thread({ botId: sharedBot, userId: p.id, kind: 'bot', ownerHidden: true })
    const apiThread = await thread({ botId: sharedBot, userId: p.id, kind: 'api' })
    if (leave === 'company') await minh.admin.members.remove({ userId: p.id })
    else await minh.spaces.removeMember({ spaceId, userId: p.id })
    const cards = [await card(sharedBot, hidden, await run(sharedBot, hidden, p.id, 'running'), false), await card(sharedBot, apiThread, await run(sharedBot, apiThread, p.id, 'running'), false)]
    await sys().transaction((tx) => reassignLeavers(tx))
    const rows = await sys().select().from(schema.waitingCard).where(inArray(schema.waitingCard.messageId, cards.map((c) => c.messageId)))
    expect(rows.map((r) => r.assigneeUserId)).toEqual([p.id, p.id])
  }
  expect(await sys().transaction((tx) => openCardsOf(tx, minhId))).toEqual([])
})

test('tin tới giữa lúc gỡ: không thành lượt mới', async () => {
  const p = await join('Gửi muộn')
  await minh.spaces.addMembers({ spaceId, userIds: [p.id], role: 'member' })
  const [cred] = await sys().insert(schema.modelCredential).values({ orgId, ownerId: minhId, label: 'Gửi', baseUrl: 'https://m.test', apiKey: 'x', models: ['m'] }).returning()
  await sys().update(schema.bot).set({ modelProvider: cred!.id, modelId: 'm' }).where(eq(schema.bot.id, sharedBot))
  let sending!: Promise<PromiseSettledResult<unknown>[]>
  await sys().transaction(async (tx) => {
    await tx.delete(schema.member).where(eq(schema.member.userId, p.id))
    sending = Promise.allSettled([p.rpc.threads.send({ botId: sharedBot, text: 'muộn', clientNonce: crypto.randomUUID() })])
    await new Promise((r) => setTimeout(r, 500))
  })
  expect((await sending)[0]).toMatchObject({ status: 'rejected', reason: { code: 'FORBIDDEN' } })
  expect(await sys().select().from(schema.run).where(eq(schema.run.userId, p.id))).toEqual([])
})

test('việc nền của Kho không nhận space Cá nhân của người đã đi', async () => {
  const p = await join('Kho riêng')
  const [personal] = await sys().select().from(schema.space).where(and(eq(schema.space.ownerId, p.id), eq(schema.space.isPersonal, true)))
  const seed = async (rpc: Rpc, sp: string, name: string) => {
    const { id } = await rpc.kb.create({ spaceId: sp, name })
    await rpc.kb.facts.add({ collectionId: id, items: [{ question: 'q?', expected: 'a', keywords: ['a'] }] })
    await rpc.kb.facts.check({ collectionId: id })
    await sys().insert(schema.kbSource).values({ orgId, collectionId: id, spaceId: sp, kind: 'url', title: name, url: 'https://x.test', addedBy: p.id })
    const [b] = await sys().select({ id: schema.bot.id }).from(schema.bot).where(eq(schema.bot.spaceId, sp))
    await logKbSearch(sys(), master(), { orgId, spaceId: sp, botId: b!.id, runId: null, query: `${name}?`, collectionIds: [id], hits: 0, topSimilarity: null, guest: false })
    return id
  }
  const mine = await seed(p.rpc, personal!.id, 'Riêng')
  const shared = await seed(minh, spaceId, 'Chung')
  await minh.admin.members.remove({ userId: p.id })
  const now = new Date(Date.now() + 3 * 86_400_000)
  const claimed = async (f: Promise<Array<{ collectionId: string }>>) => (await f).map((x) => x.collectionId).filter((c) => c === mine || c === shared)
  expect(await claimed(claimLibrarians(sys(), { now, limit: 100 }))).toEqual([shared])
  expect(await claimed(claimSources(sys(), { now, limit: 100, leaseMs: 1000 }))).toEqual([shared])
  expect(await claimed(claimFacts(sys(), master(), { now, limit: 100, leaseMs: 1000 }))).toEqual([shared])
  const { gaps, skip } = await gapBatch(sys(), master(), { orgId, limit: 100, now })
  const logs = await sys().select({ id: schema.kbSearchLog.id, spaceId: schema.kbSearchLog.spaceId }).from(schema.kbSearchLog)
  const taken = [...gaps.map((g) => g.logId), ...skip]
  expect(logs.filter((l) => taken.includes(l.id)).map((l) => l.spaceId)).toEqual([spaceId])
})
