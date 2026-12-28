// GĐ 3 đợt 4: API trò chuyện mật. Chỉ người của cuộc dùng được; chủ bot, quản trị, chủ space đoán được id thread vẫn NOT_FOUND.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { and, eq } from 'drizzle-orm'
import { appendMessage, createApiThread, createWorkThread, deleteSealedThread, privateSessionKey, readMessage, schema, updateMessageBlocks } from '@aris/db'
import { issueKey, rpcClient, runtimeCalls, seedCredential, startTestApi, type TestApi } from './helpers.ts'

type Rpc = ReturnType<typeof rpcClient>
const SECRET = 'chuỗi đánh dấu MẬT-7781'
let api: TestApi, admin: Rpc, binh: Rpc, quantri: Rpc, lan: Rpc
let adminCookie: string, binhCookie: string, lanCookie: string
let orgId: string, spaceId: string, botId: string, lanId: string, binhId: string, threadId: string, session: string, botMsg: string, runId: string
const sys = () => api.deps.systemDb
const master = () => api.deps.env.masterKey
const NOT_FOUND = { code: 'NOT_FOUND' }

beforeAll(async () => {
  api = await startTestApi()
  adminCookie = await api.signUp('a@anphat.vn', 'Minh Anh'); admin = rpcClient(api, adminCookie)
  const me = await admin.me.get(); orgId = me.org.id
  const join = async (email: string, name: string) => {
    await admin.members.invite({ email, role: 'member' })
    const cookie = await api.signUp(email, name)
    const c = rpcClient(api, cookie)
    return { cookie, c, id: (await c.me.get()).user.id }
  }
  const b = await join('b@anphat.vn', 'Bình'), q = await join('q@anphat.vn', 'Quân'), l = await join('l@anphat.vn', 'Lan')
  binh = b.c; binhId = b.id; binhCookie = b.cookie; quantri = q.c; lan = l.c; lanId = l.id; lanCookie = l.cookie
  spaceId = (await admin.spaces.create({ name: 'Kho' })).id
  await admin.spaces.addMembers({ spaceId, userIds: [b.id, q.id], role: 'admin' })
  await admin.spaces.addMembers({ spaceId, userIds: [l.id], role: 'member' })
  await seedCredential(api, { id: 'cred-1', orgId, ownerId: me.user.id, models: ['m-1'] })
  botId = (await binh.bots.create({ spaceId, name: 'Sổ' })).id
  await admin.bots.update({ id: botId, patch: { modelProvider: 'cred-1', modelId: 'm-1' } })
})
afterAll(async () => { await api?.close() })

test('mở hai lần ra cùng một cuộc; chưa mở thì get trả null; mỗi người một cuộc riêng', async () => {
  expect(await lan.threads.sealed.get({ botId })).toBeNull()
  const a = await lan.threads.sealed.open({ botId })
  const b = await lan.threads.sealed.open({ botId })
  expect(b.threadId).toBe(a.threadId)
  threadId = a.threadId; session = `${botId}+${threadId}`
  const got = await lan.threads.sealed.get({ botId })
  expect(got!.threadId).toBe(threadId)
  const [th] = await sys().select().from(schema.thread).where(eq(schema.thread.id, threadId))
  expect(th).toMatchObject({ kind: 'sealed', userId: lanId })
  // Chưa có tin: tính 60 ngày từ lúc tạo.
  expect(got!.expiresAt.getTime()).toBe(th!.createdAt.getTime() + 60 * 86_400_000)
  expect(await binh.threads.sealed.get({ botId })).toBeNull()
})

test('gửi, đọc, nghe, dừng chạy đúng khoá phiên <bot>+<thread>', async () => {
  const sent = await lan.threads.send({ botId, sealedThreadId: threadId, text: SECRET, clientNonce: 's1' })
  runId = sent.runId
  const [run] = await sys().select().from(schema.run).where(eq(schema.run.id, runId))
  expect(run).toMatchObject({ threadId, userId: lanId })
  const prompt = runtimeCalls(api).find(([n, p]) => n === 'prompt' && p.runId === runId)
  expect(prompt![1]).toMatchObject({ botId: session, text: SECRET })
  botMsg = (await sys().transaction((tx) => appendMessage(tx, master(), { threadId, role: 'bot', runId, blocks: [{ type: 'text', text: `Đã ghi nhận ${SECRET}` }] }))).id
  const h = await lan.threads.history({ botId, sealedThreadId: threadId })
  expect(h).toMatchObject({ threadId, readOnly: false })
  expect(JSON.stringify(h.messages)).toContain(SECRET)
  expect((await lan.threads.history({ botId })).threadId).not.toBe(threadId)
  expect(JSON.stringify((await lan.threads.history({ botId })).messages)).not.toContain(SECRET)
  const [last] = await sys().select().from(schema.message).where(eq(schema.message.id, botMsg))
  expect((await lan.threads.sealed.get({ botId }))!.expiresAt.getTime()).toBe(last!.createdAt.getTime() + 60 * 86_400_000)
  const ac = new AbortController()
  for await (const it of await lan.threads.subscribe({ botId, sealedThreadId: threadId, afterSeq: 0 }, { signal: ac.signal })) {
    expect(it).toBeTruthy(); break
  }
  ac.abort()
  await lan.threads.stop({ botId, sealedThreadId: threadId })
  expect(runtimeCalls(api)).toContainEqual(['cancel', session, { stop: true }])
})

test('chủ bot, quản trị, chủ space đoán được id thread vẫn NOT_FOUND ở mọi lời gọi, kể cả kèm userId', async () => {
  for (const who of [admin, binh, quantri]) {
    await expect(who.threads.history({ botId, sealedThreadId: threadId })).rejects.toMatchObject(NOT_FOUND)
    await expect(who.threads.history({ botId, sealedThreadId: threadId, userId: lanId })).rejects.toMatchObject(NOT_FOUND)
    await expect(who.threads.send({ botId, sealedThreadId: threadId, text: 'chen', clientNonce: 'x1' })).rejects.toMatchObject(NOT_FOUND)
    await expect(who.threads.stop({ botId, sealedThreadId: threadId })).rejects.toMatchObject(NOT_FOUND)
    for (const userId of [undefined, lanId]) {
      await expect((async () => { for await (const _ of await who.threads.subscribe({ botId, afterSeq: 0, sealedThreadId: threadId, userId })) break })()).rejects.toMatchObject(NOT_FOUND)
    }
    expect(await who.threads.sealed.get({ botId })).toBeNull()
    // Lịch sử thường của Lan (chủ bot, quản trị xem hộ) không lẫn tin mật.
    const h = await who.threads.history({ botId, userId: lanId }).catch(() => ({ messages: [] }))
    expect(JSON.stringify(h.messages)).not.toContain(SECRET)
  }
  expect(await sys().select().from(schema.message).where(and(eq(schema.message.threadId, threadId), eq(schema.message.clientNonce, 'x1')))).toHaveLength(0)
})

test('sealedThreadId không nhận thread api, việc nền, hay đi cùng id thread khác', async () => {
  const at = await createApiThread(sys(), { orgId, spaceId, botId, userId: lanId })
  const wt = await sys().transaction((tx) => createWorkThread(tx, { botId, userId: lanId }))
  const own = (await lan.threads.history({ botId })).threadId
  for (const id of [at.id, wt.id, own]) {
    await expect(lan.threads.history({ botId, sealedThreadId: id })).rejects.toMatchObject(NOT_FOUND)
    await expect(lan.threads.send({ botId, sealedThreadId: id, text: 'a', clientNonce: `k-${id}` })).rejects.toMatchObject(NOT_FOUND)
    await expect(lan.threads.stop({ botId, sealedThreadId: id })).rejects.toMatchObject(NOT_FOUND)
  }
  await expect(lan.threads.send({ botId, sealedThreadId: threadId, testThreadId: own, text: 'a', clientNonce: 'mix' })).rejects.toMatchObject(NOT_FOUND)
  await expect(lan.threads.history({ botId, sealedThreadId: threadId, apiThreadId: at.id })).rejects.toMatchObject(NOT_FOUND)
  await expect(lan.threads.stop({ botId, sealedThreadId: threadId, testThreadId: own })).rejects.toMatchObject(NOT_FOUND)
})

test('gửi kèm tệp bị từ chối', async () => {
  await expect(lan.threads.send({ botId, sealedThreadId: threadId, text: 'tệp', clientNonce: 'f1', fileIds: ['khong-co'] }))
    .rejects.toMatchObject({ message: 'Trò chuyện mật chưa nhận tệp đính kèm.' })
})

test('tìm tin, people, chia sẻ, tách nhánh, chấm điểm, /v1 không thấy tin mật', async () => {
  await lan.threads.send({ botId, text: 'đánh dấu thường', clientNonce: 'n1' })
  // Đối chứng: tìm tin vẫn chạy với chat thường.
  expect(JSON.stringify(await lan.threads.search({ q: 'đánh dấu' }))).toContain('thường')
  for (const who of [lan, binh, admin]) expect(JSON.stringify(await who.threads.search({ q: 'đánh dấu' }))).not.toContain('MẬT-7781')
  expect((await binh.threads.people({ botId })).people.find((p) => p.userId === lanId)?.messages ?? 0).toBe(1)
  const preview = await lan.threads.shares.preview({ botId, scope: 'all' })
  expect(preview.messages).toBe(1)
  await expect(lan.threads.fork({ botId, messageId: botMsg })).rejects.toMatchObject(NOT_FOUND)
  await expect(lan.threads.rate({ botId, messageId: botMsg, value: 1 })).rejects.toThrow()
  await expect(lan.threads.react({ botId, messageId: botMsg, emoji: '👍', on: true })).rejects.toMatchObject(NOT_FOUND)
  for (const cookie of [lanCookie, binhCookie, adminCookie]) {
    const key = await issueKey(api, cookie, { spaceId, level: 'read' })
    const get = (path: string) => api.request(path, { headers: { authorization: `Bearer ${key}` } })
    expect((await get(`/v1/conversations/${threadId}/messages`)).status).toBe(404)
    expect((await get(`/v1/runs/${runId}`)).status).toBe(404)
    expect(await (await get('/v1/conversations')).text()).not.toContain(threadId)
    expect(await (await get('/v1/search?q=danh%20dau')).text()).not.toContain('MẬT-7781')
  }
})

test('đọc to tin mật bị từ chối trước khi tra giọng', async () => {
  const r = await api.request(`/api/voice/read?messageId=${botMsg}&part=0`, { headers: { cookie: lanCookie } })
  expect(r.status).toBe(404)
})

test('trả lời muộn câu hỏi mật: vào đúng cuộc mật, không sang chat thường; gửi lỗi thì thẻ trở lại', async () => {
  const card = async (id: string) => sys().transaction(async (tx) => {
    const base = { kind: 'ask', id, botId, question: `Hỏi ${SECRET} ${id}?`, since: new Date(Date.now() - 3_600_000).toISOString() }
    const m = await appendMessage(tx, master(), { threadId, role: 'bot', blocks: [{ type: 'card', card: { ...base, state: 'waiting' } }] })
    await updateMessageBlocks(tx, master(), { messageId: m.id, blocks: [{ type: 'card', card: { ...base, state: 'timeout' } }] })
    return m.id
  })
  const normal = (await lan.threads.history({ botId })).threadId
  const normalCount = async () => (await sys().select().from(schema.message).where(eq(schema.message.threadId, normal))).length
  const before = await normalCount()
  const messageId = await card('c-mat')
  await expect(binh.today.answerExpired({ messageId, cardId: 'c-mat', answer: 'chen' })).rejects.toMatchObject(NOT_FOUND)
  await lan.today.answerExpired({ messageId, cardId: 'c-mat', answer: 'Anh Hùng' })
  const prompt = runtimeCalls(api).filter(([n]) => n === 'prompt').at(-1)!
  expect(prompt[1].botId).toBe(session)
  expect(prompt[1].text).toContain('Anh Hùng')
  expect(await normalCount()).toBe(before)

  const failId = await card('c-loi')
  const rt = api.deps.runtime, real = rt.prompt
  rt.prompt = async () => { throw new Error('runtime hỏng') }
  try { await expect(lan.today.answerExpired({ messageId: failId, cardId: 'c-loi', answer: 'Có' })).rejects.toThrow() } finally { rt.prompt = real }
  const stored = await sys().transaction((tx) => readMessage(tx, master(), failId))
  expect((stored!.blocks[0] as { card: Record<string, unknown> }).card).not.toHaveProperty('lateAnsweredAt')
  expect(await normalCount()).toBe(before)
})

test('xoá: chỉ người của cuộc; runtime chưa xoá được thì báo chưa xoá, không báo đã xoá', async () => {
  for (const who of [admin, binh, quantri]) await expect(who.threads.sealed.remove({ botId, threadId })).rejects.toMatchObject(NOT_FOUND)
  const own = (await lan.threads.history({ botId })).threadId
  await expect(lan.threads.sealed.remove({ botId, threadId: own })).rejects.toMatchObject(NOT_FOUND)
  const busy = { code: 'CONFLICT', message: 'Chưa xoá được, thử lại sau ít giây.' }
  // Runtime giả không xoá gì, trả 'busy'.
  await expect(lan.threads.sealed.remove({ botId, threadId })).rejects.toMatchObject(busy)
  const rt = api.deps.runtime, real = rt.sealedPurge
  try {
    rt.sealedPurge = async () => { throw new Error('runtime không trả lời') }
    await expect(lan.threads.sealed.remove({ botId, threadId })).rejects.toMatchObject(busy)
    rt.sealedPurge = async (id) => ({ result: await sys().transaction((tx) => deleteSealedThread(tx, id)) })
    await sys().update(schema.run).set({ status: 'running' }).where(eq(schema.run.threadId, threadId))
    await expect(lan.threads.sealed.remove({ botId, threadId })).rejects.toMatchObject(busy)
    await sys().update(schema.run).set({ status: 'completed' }).where(eq(schema.run.threadId, threadId))
    expect(await lan.threads.sealed.remove({ botId, threadId })).toEqual({ ok: true })
  } finally { rt.sealedPurge = real }
  expect(await lan.threads.sealed.get({ botId })).toBeNull()
  await expect(lan.threads.history({ botId, sealedThreadId: threadId })).rejects.toMatchObject(NOT_FOUND)
  // Mở lại là cuộc mới, trống.
  threadId = (await lan.threads.sealed.open({ botId })).threadId
  session = `${botId}+${threadId}`
  expect((await lan.threads.history({ botId, sealedThreadId: threadId })).messages).toEqual([])
})

test('gửi tin đúng lúc đang xoá: xoá khoá dòng trước thì lời gửi NOT_FOUND, không có lượt mồ côi', async () => {
  const doomed = threadId
  let sending!: Promise<unknown>
  await sys().transaction(async (tx) => {
    expect(await deleteSealedThread(tx, doomed)).toBe('deleted')
    // Chưa commit: lời gửi còn thấy thread, chờ ở khoá dòng.
    sending = lan.threads.send({ botId, sealedThreadId: doomed, text: 'chen lúc xoá', clientNonce: 'race-1' }).then(() => 'gửi được', (e: unknown) => e)
    await new Promise((r) => setTimeout(r, 500))
  })
  expect(await sending).toMatchObject(NOT_FOUND)
  expect(await sys().select().from(schema.run).where(eq(schema.run.threadId, doomed))).toHaveLength(0)
  expect(await sys().select().from(schema.message).where(eq(schema.message.threadId, doomed))).toHaveLength(0)
  // Chiều ngược lại: tin vào trước thì xoá trả 'busy'.
  threadId = (await lan.threads.sealed.open({ botId })).threadId
  session = `${botId}+${threadId}`
  await lan.threads.send({ botId, sealedThreadId: threadId, text: 'vào trước', clientNonce: 'race-2' })
  expect(await sys().transaction((tx) => deleteSealedThread(tx, threadId))).toBe('busy')
})

test('bot CLI: từ chối mở', async () => {
  const cli = (await binh.bots.create({ spaceId, name: 'Máy' })).id
  await sys().update(schema.bot).set({ engine: 'agent' }).where(eq(schema.bot.id, cli))
  for (const who of [lan, binh]) await expect(who.threads.sealed.open({ botId: cli })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' })
  expect(await sys().select().from(schema.thread).where(and(eq(schema.thread.botId, cli), eq(schema.thread.kind, 'sealed')))).toHaveLength(0)
})

test('người rời space: lượt đang chạy trong cuộc mật bị dừng, không mở và không đọc được nữa', async () => {
  const before = runtimeCalls(api).length
  await admin.spaces.removeMember({ spaceId, userId: lanId })
  expect(runtimeCalls(api).slice(before)).toContainEqual(['cancel', privateSessionKey({ id: threadId, userId: lanId, kind: 'sealed' }, { id: botId, ownerId: binhId }), { stop: true }])
  await expect(lan.threads.sealed.open({ botId })).rejects.toMatchObject(NOT_FOUND)
  await expect(lan.threads.history({ botId, sealedThreadId: threadId })).rejects.toMatchObject(NOT_FOUND)
  await expect(lan.threads.send({ botId, sealedThreadId: threadId, text: 'a', clientNonce: 'roi' })).rejects.toMatchObject(NOT_FOUND)
})
