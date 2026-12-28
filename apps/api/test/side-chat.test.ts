// NC23b: side.* — hỏi ngang trong chat riêng: tạo cuộc, BUSY, chặn nhóm/CLI, riêng tư, subscribe, close.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { eq } from 'drizzle-orm'
import { privateSessionKey, schema, setSideAnswer } from '@aris/db'
import { SIDE_ERRORS, type SideChat } from '@aris/contracts'
import { RuntimeError } from '../src/runtime-client.ts'
import { rpcClient, runtimeCalls, startTestApi, type TestApi } from './helpers.ts'

type Rpc = ReturnType<typeof rpcClient>
let api: TestApi, minh: Rpc, lan: Rpc, spaceId: string, botId: string, cliBotId: string, groupId: string, minhId: string, orgId: string

beforeAll(async () => {
  api = await startTestApi()
  minh = rpcClient(api, await api.signUp('minh@anphat.vn', 'Minh Anh'))
  await minh.members.invite({ email: 'lan@anphat.vn', role: 'member' })
  lan = rpcClient(api, await api.signUp('lan@anphat.vn', 'Lan'))
  spaceId = (await minh.spaces.create({ name: 'Kho' })).id
  ;[{ orgId }] = await api.deps.systemDb.select({ orgId: schema.space.orgId }).from(schema.space).where(eq(schema.space.id, spaceId))
  const lanId = (await lan.me.get()).user.id
  minhId = (await minh.me.get()).user.id
  await api.deps.systemDb.insert(schema.spaceMember).values({ spaceId, userId: lanId, orgId, role: 'member' })
  botId = (await minh.bots.create({ spaceId, name: 'Kho nhập' })).id
  cliBotId = (await minh.bots.create({ spaceId, name: 'Kho CLI' })).id
  const b2 = (await minh.bots.create({ spaceId, name: 'Kho hai' })).id
  await api.deps.systemDb.update(schema.bot).set({ engine: 'agent', agent: 'codex', agentModel: 'gpt-5' }).where(eq(schema.bot.id, cliBotId))
  groupId = (await minh.groups.create({ spaceId, name: 'Nhóm kho', botIds: [botId, b2] })).id
})
afterAll(async () => { await api?.close() })

const answer = (entryId: string, text: string, status?: 'done' | 'failed') =>
  api.deps.systemDb.transaction((tx) => setSideAnswer(tx, api.deps.env.masterKey, { entryId, answer: text, ...(status ? { status } : {}) }))

test('ask không chatId tạo cuộc với tiêu đề 30 ký tự đầu và gọi runtime với khoá phiên riêng', async () => {
  const q = '  Ăn gì hôm nay để khoẻ mạnh và tiết kiệm tiền nhỉ bạn ơi?  '
  const r = await minh.side.ask({ botId, question: q })
  const [th] = await api.deps.systemDb.select().from(schema.thread).where(eq(schema.thread.botId, botId))
  const [b] = await api.deps.systemDb.select().from(schema.bot).where(eq(schema.bot.id, botId))
  expect(runtimeCalls(api).at(-1)).toEqual(['sideAsk', privateSessionKey(th!, b!), { entryId: r.entryId, chatId: r.chatId, question: q.trim(), pairs: [], userId: minhId }])
  const list = await minh.side.list({ botId })
  expect(list).toHaveLength(1)
  expect(list[0]!.title).toBe([...q.trim()].slice(0, 30).join('').trim())
  expect(list[0]!.entries[0]).toMatchObject({ id: r.entryId, seq: 1, question: q.trim(), status: 'answering' })
})

test('ask lần hai khi đang trả lời là CONFLICT; xong thì hỏi tiếp kèm pairs', async () => {
  const [chat] = await minh.side.list({ botId })
  const first = chat!.entries[0]!
  await expect(minh.side.ask({ botId, chatId: chat!.id, question: 'Còn nữa?' })).rejects.toMatchObject({ code: 'CONFLICT', message: SIDE_ERRORS.busy })
  await answer(first.id, 'Ăn cơm')
  const r2 = await minh.side.ask({ botId, chatId: chat!.id, question: 'Còn nữa?' })
  expect((runtimeCalls(api).at(-1) as unknown as unknown[])[2]).toMatchObject({ entryId: r2.entryId, pairs: [{ question: first.question, answer: 'Ăn cơm' }] })
  await answer(r2.entryId, 'Ăn phở')
})

test('câu hỏi rỗng và quá dài là BAD_REQUEST', async () => {
  await expect(minh.side.ask({ botId, question: '   ' })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await expect(minh.side.ask({ botId, question: 'a'.repeat(4001) })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
})

test('nhóm và bot CLI bị FORBIDDEN', async () => {
  await expect(minh.side.ask({ botId: groupId, question: 'Hi' })).rejects.toMatchObject({ code: 'FORBIDDEN', message: SIDE_ERRORS.group })
  await expect(minh.side.list({ botId: groupId })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(minh.side.ask({ botId: cliBotId, question: 'Hi' })).rejects.toMatchObject({ code: 'FORBIDDEN', message: SIDE_ERRORS.cli })
})

test('người khác không list, hỏi tiếp, cancel hay close được cuộc của Minh', async () => {
  const [chat] = await minh.side.list({ botId })
  expect(await lan.side.list({ botId })).toEqual([])
  await expect(lan.side.ask({ botId, chatId: chat!.id, question: 'Chen vào' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(lan.side.cancel({ entryId: chat!.entries[0]!.id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(lan.side.close({ chatId: chat!.id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(lan.side.subscribe({ chatId: chat!.id }).then((it) => it[Symbol.asyncIterator]().next())).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('cancel gọi runtime với entryId của mình', async () => {
  const r = await minh.side.ask({ botId, question: 'Câu để huỷ' })
  await expect(minh.side.cancel({ entryId: r.entryId })).resolves.toEqual({ ok: true })
  expect(runtimeCalls(api).at(-1)).toEqual(['sideCancel', r.entryId])
  await answer(r.entryId, '', 'failed')
})

test('runtime lỗi thì mục thành failed, cuộc không kẹt BUSY', async () => {
  const rt = api.deps.runtime as unknown as { sideAsk: () => Promise<void> }
  const old = rt.sideAsk
  rt.sideAsk = async () => { throw new RuntimeError('INTERNAL', 'hỏng', 500) }
  try { await expect(minh.side.ask({ botId, question: 'Sẽ hỏng' })).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE', message: 'Không kết nối được bot' }) } finally { rt.sideAsk = old }
  const chat = (await minh.side.list({ botId })).find((c) => c.title === 'Sẽ hỏng')!
  expect(chat.entries[0]).toMatchObject({ status: 'failed', error: 'Không kết nối được bot' })
  await expect(minh.side.ask({ botId, chatId: chat.id, question: 'Thử lại' })).resolves.toBeTruthy()
})

test('subscribe nhận bản đầu, rồi bản mới sau khi trả lời và notify', async () => {
  const r = await minh.side.ask({ botId, question: 'Theo dõi' })
  const ctl = new AbortController()
  const it = (await minh.side.subscribe({ chatId: r.chatId }, { signal: ctl.signal }))[Symbol.asyncIterator]()
  const first = await it.next()
  expect((first.value as SideChat).entries[0]!.status).toBe('answering')
  const next = it.next()
  await answer(r.entryId, 'Xong rồi')
  await api.deps.systemDb.execute(`select pg_notify('aris_events', 'side:${r.chatId}')` as never)
  const second = await next
  expect((second.value as SideChat).entries[0]).toMatchObject({ status: 'done', answer: 'Xong rồi' })
  ctl.abort()
})

test('close xoá cuộc; đang trả lời thì huỷ runtime trước', async () => {
  const r = await minh.side.ask({ botId, question: 'Đóng khi đang chạy' })
  await expect(minh.side.close({ chatId: r.chatId })).resolves.toEqual({ ok: true })
  expect(runtimeCalls(api).at(-1)).toEqual(['sideCancel', r.entryId])
  expect((await minh.side.list({ botId })).find((c) => c.id === r.chatId)).toBeUndefined()
  const rows = await api.deps.systemDb.select().from(schema.sideEntry).where(eq(schema.sideEntry.id, r.entryId))
  expect(rows).toHaveLength(0)
})

test('bot lưu trữ là PRECONDITION_FAILED', async () => {
  const id = (await minh.bots.create({ spaceId, name: 'Kho cũ' })).id
  await api.deps.systemDb.update(schema.bot).set({ archivedAt: new Date() }).where(eq(schema.bot.id, id))
  await expect(minh.side.ask({ botId: id, question: 'Hi' })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' })
})

test('hai ask song song vào một cuộc: đúng một CONFLICT', async () => {
  const r = await minh.side.ask({ botId, question: 'Cuộc song song' })
  await answer(r.entryId, 'ok')
  const res = await Promise.allSettled([minh.side.ask({ botId, chatId: r.chatId, question: 'A' }), minh.side.ask({ botId, chatId: r.chatId, question: 'B' })])
  expect(res.filter((x) => x.status === 'fulfilled')).toHaveLength(1)
  const bad = res.filter((x): x is PromiseRejectedResult => x.status === 'rejected')
  expect(bad).toHaveLength(1)
  expect(bad[0]!.reason).toMatchObject({ code: 'CONFLICT' })
})
