// NC23a: threads.search (tìm tin cho web) và aroundSeq của lịch sử.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { eq } from 'drizzle-orm'
import { appendMessage, createApiThread, schema } from '@aris/db'
import { trimSnippet } from '../src/chat-search.ts'
import { rpcClient, startTestApi, type TestApi } from './helpers.ts'

type Rpc = ReturnType<typeof rpcClient>
let api: TestApi, minh: Rpc, lan: Rpc, spaceId: string, tuan: string, mai: string, groupId: string, groupThread: string, botThread: string, apiThread: string

const post = (threadId: string, text: string, role: 'user' | 'bot' = 'user') =>
  api.deps.systemDb.transaction((tx) => appendMessage(tx, api.deps.env.masterKey, { threadId, role, blocks: [{ type: 'text', text }] }))

beforeAll(async () => {
  api = await startTestApi()
  minh = rpcClient(api, await api.signUp('minh@anphat.vn', 'Minh Anh'))
  await minh.members.invite({ email: 'lan@anphat.vn', role: 'member' })
  lan = rpcClient(api, await api.signUp('lan@anphat.vn', 'Lan'))
  spaceId = (await minh.spaces.create({ name: 'Kho' })).id
  const [{ orgId }] = await api.deps.systemDb.select({ orgId: schema.space.orgId }).from(schema.space).where(eq(schema.space.id, spaceId))
  const lanId = (await lan.me.get()).user.id
  await api.deps.systemDb.insert(schema.spaceMember).values({ spaceId, userId: lanId, orgId, role: 'member' })
  tuan = (await minh.bots.create({ spaceId, name: 'Tuấn' })).id
  mai = (await minh.bots.create({ spaceId, name: 'Mai' })).id
  await api.deps.systemDb.update(schema.bot).set({ mascot: 'fox' }).where(eq(schema.bot.id, tuan))
  botThread = (await minh.threads.history({ botId: tuan })).threadId
  const g = await minh.groups.create({ spaceId, name: 'Đội bán hàng', botIds: [tuan, mai] })
  groupId = g.id
  groupThread = (await api.deps.systemDb.select({ t: schema.botGroup.threadId }).from(schema.botGroup).where(eq(schema.botGroup.id, groupId)))[0]!.t
  const me = await minh.me.get()
  apiThread = (await createApiThread(api.deps.systemDb, { orgId: me.org.id, spaceId, botId: tuan, userId: me.user.id })).id
  await post(botThread, 'Báo giá đơn hàng áo thun')
  await post(groupThread, 'Nhóm bàn BÁO GIÁ khách mới', 'bot')
  await post(apiThread, 'Hội thoại api có báo giá')
  // thread riêng của Lan với bot Tuấn: Minh không được thấy
  const lanThread = (await lan.threads.history({ botId: tuan })).threadId
  await post(lanThread, 'Bí mật của Lan: báo giá riêng')
})
afterAll(async () => { await api?.close() })

test('thấy tin trong chat riêng, api và nhóm; không thấy thread của người khác; có tên, linh vật, thành viên nhóm', async () => {
  const r = await minh.threads.search({ q: 'bao gia' })
  expect(r.hits).toHaveLength(3)
  expect(JSON.stringify(r)).not.toContain('Bí mật của Lan')
  const bot = r.hits.find((h) => h.threadId === botThread)!
  expect(bot).toMatchObject({ kind: 'bot', botId: tuan, groupId: null, title: 'Tuấn', mascot: 'fox' })
  expect(bot.snippet).toContain('Báo giá'); expect(typeof bot.seq).toBe('number'); expect(Date.parse(bot.at)).not.toBeNaN()
  expect(r.hits.find((h) => h.threadId === apiThread)).toMatchObject({ kind: 'api', botId: tuan, groupId: null, title: 'Tuấn' })
  const g = r.hits.find((h) => h.threadId === groupThread)!
  expect(g).toMatchObject({ kind: 'group', botId: null, groupId, title: 'Đội bán hàng', mascot: null })
  expect(g.members!.map((m) => m.botId).sort()).toEqual([tuan, mai].sort())
  expect(r.more).toBe(false)
})

test('Lan chỉ thấy tin của mình (và nhóm), không lộ tên bot của thread Minh', async () => {
  const r = await lan.threads.search({ q: 'báo giá' })
  expect(r.hits.map((h) => h.threadId)).not.toContain(botThread)
  expect(r.hits.map((h) => h.threadId)).not.toContain(apiThread)
  expect(r.hits.some((h) => h.snippet.includes('Bí mật của Lan'))).toBe(true)
  expect(r.hits.find((h) => h.threadId === groupThread)).toMatchObject({ kind: 'group', groupId })
})

test('nhóm đã lưu trữ không còn trong kết quả', async () => {
  await api.deps.systemDb.update(schema.botGroup).set({ archivedAt: new Date() }).where(eq(schema.botGroup.id, groupId))
  expect((await minh.threads.search({ q: 'bao gia' })).hits.map((h) => h.threadId)).not.toContain(groupThread)
  await api.deps.systemDb.update(schema.botGroup).set({ archivedAt: null }).where(eq(schema.botGroup.id, groupId))
})

test('q ngắn quá và cursor sai bị từ chối', async () => {
  await expect(minh.threads.search({ q: 'a' })).rejects.toThrow()
  await expect(minh.threads.search({ q: 'báo giá', cursor: 'xyz' })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
})

const forged = ['2025-13-01 00:00:00+00|a', '2025-01-01 00:00:00+99|a', '0000-01-01 00:00:00+00|a', '2025-01-01 00:00:00+00|a\0b'].map((s) => Buffer.from(s).toString('base64url'))

test('con trỏ sửa tay (ngày sai, múi giờ lạ, năm 0, ký tự NUL) là BAD_REQUEST', async () => {
  for (const cursor of forged) await expect(minh.threads.search({ q: 'báo giá', cursor })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
})

test('còn tin cũ hơn thì trả mốc đã quét tới (giờ của tin cuối đã xét)', async () => {
  const sent = []
  for (let i = 0; i < 9; i++) sent.push(await post(botThread, `mốc-quét ${i}`))
  const r = await minh.threads.search({ q: 'moc-quet' })
  expect(r.more).toBe(true)
  expect(r.scannedTo).toBe(sent[1]!.createdAt.toISOString())
  expect((await minh.threads.search({ q: 'moc-quet', cursor: r.cursor! })).scannedTo).toBeNull()
})

test('aroundSeq: tin đích nằm trong trang; kèm beforeSeq thì BAD_REQUEST', async () => {
  for (let i = 0; i < 50; i++) await post(botThread, `tin đệm ${i}`)
  const target = await post(botThread, 'Tin đích cần nhảy tới')
  for (let i = 0; i < 30; i++) await post(botThread, `tin sau ${i}`)
  const seq = target.seq
  const h = await minh.threads.history({ botId: tuan, aroundSeq: seq })
  expect(h.messages.some((m) => m.id === target.id)).toBe(true)
  for (let i = 0; i < 50; i++) await post(groupThread, `nhóm đệm ${i}`)
  const gt = await post(groupThread, 'Tin nhóm đích', 'bot')
  for (let i = 0; i < 80; i++) await post(groupThread, `nhóm sau ${i}`)
  expect(JSON.stringify((await minh.groups.history({ id: groupId })).messages)).not.toContain('Tin nhóm đích')
  const gh = await minh.groups.history({ id: groupId, aroundSeq: gt.seq })
  expect(gh.messages.some((m) => JSON.stringify(m).includes('Tin nhóm đích'))).toBe(true)
  await expect(minh.threads.history({ botId: tuan, aroundSeq: seq, beforeSeq: seq })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await expect(minh.groups.history({ id: groupId, aroundSeq: 2, beforeSeq: 3 })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
})

test('snippet tối đa 120 ký tự và chứa chỗ khớp', async () => {
  await post(botThread, `${'đầu '.repeat(60)}ĐƠN-HÀNG-ĐẶC-BIỆT${' cuối'.repeat(60)}`)
  const r = await minh.threads.search({ q: 'don-hang-dac-biet' })
  expect(r.hits).toHaveLength(1)
  expect(r.hits[0]!.snippet.length).toBeLessThanOrEqual(120); expect(r.hits[0]!.snippet).toContain('ĐƠN-HÀNG-ĐẶC-BIỆT')
})

test('trimSnippet: không chẻ emoji, không cắt ngang nhãn che', () => {
  const text = `${'😀'.repeat(100)} khớp ${'x'.repeat(30)}[khoá bị che · 40 ký tự]${'y'.repeat(100)}`
  const out = trimSnippet(text, 'khop')
  expect(out).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/)
  expect(out).toContain('khớp'); expect(Array.from(out).length).toBeLessThanOrEqual(120)
  const emo = trimSnippet(`${'😀'.repeat(150)} khớp ${'y'.repeat(150)}`, 'khop')
  expect(emo).toContain('khớp'); expect(Array.from(emo).length).toBeLessThanOrEqual(120)
  const tail = trimSnippet(`${'a'.repeat(200)} khớp [khoá bị che · 40 ký tự]${'z'.repeat(5)}`, 'khop')
  expect(tail.includes('[khoá bị che') ? tail.includes('ký tự]') : !tail.includes('ký tự]')).toBe(true)
  expect(tail).toContain('khớp'); expect(Array.from(tail).length).toBeLessThanOrEqual(120)
  // Mép cắt rơi giữa nhãn: nhãn bị bỏ trọn, không còn mẩu nào.
  const cut = trimSnippet(`${'a'.repeat(100)} khớp ${'b'.repeat(52)}[khoá bị che · 40 ký tự]${'z'.repeat(100)}`, 'khop')
  expect(cut).toContain('khớp'); expect(cut).not.toMatch(/\[khoá|ký tự\]/); expect(Array.from(cut).length).toBeLessThanOrEqual(120)
})

test('trimSnippet: bỏ dấu markdown nhẹ, giữ nhãn che, có "…" ở mép bị cắt', () => {
  const md = trimSnippet('## Tiêu đề\n- **AOV** là *giá trị* đơn, xem [báo cáo](https://x.vn/a) và `code` _nhấn mạnh_ snake_case\n> trích', 'aov')
  expect(md).toBe('Tiêu đề AOV là giá trị đơn, xem báo cáo và code nhấn mạnh snake_case trích')
  const lab = trimSnippet('**khoá** [bí mật: my_key_*] và [khoá bị che · 40 ký tự]', 'khoa')
  expect(lab).toBe('khoá [bí mật: my_key_*] và [khoá bị che · 40 ký tự]')
  const long = trimSnippet(`${'từ '.repeat(60)}KHỚP ${'chữ '.repeat(60)}`, 'khop')
  expect(long.startsWith('…') && long.endsWith('…')).toBe(true)
  expect(long).toContain('KHỚP'); expect(Array.from(long).length).toBeLessThanOrEqual(120)
  for (const w of long.replace(/…/g, '').trim().split(' ')) expect(['từ', 'KHỚP', 'chữ']).toContain(w) // cắt ở ranh giới khoảng trắng
  const head = trimSnippet(`KHỚP ${'x '.repeat(100)}`, 'khop')
  expect(head.startsWith('…')).toBe(false); expect(head.endsWith('…')).toBe(true)
  expect(trimSnippet('ngắn thôi', 'ngan')).toBe('ngắn thôi')
})

const pad = (n: number) => 'x '.repeat(n)

test('trimSnippet: q có ký tự markdown, nhiều khoảng trắng hay NFD vẫn giữ chỗ khớp', () => {
  for (const [body, q] of [['__init__', '__init__'], ['2*3', '2*3'], ['a\n\nb', 'a\n\nb'], ['**AOV**', '**AOV**'], ['khớp', 'khớp'.normalize('NFD')]] as const) {
    const out = trimSnippet(`${pad(80)}${body} ${pad(80)}`, q)
    expect(out).toContain(body.replace(/\n+/g, ' ').replace(/\*\*/g, '').normalize('NFC')); expect(Array.from(out).length).toBeLessThanOrEqual(120)
  }
})

test('trimSnippet: * và _ lẻ, định danh, đường dẫn giữ nguyên; chỉ bỏ cặp nhấn mạnh', () => {
  expect(trimSnippet('tính 2*3 = 6 và a * b', 'x')).toBe('tính 2*3 = 6 và a * b')
  expect(trimSnippet('xoá *.log và **/*.tmp, __init__, snake_case, /tmp/_cache/file_', 'x')).toBe('xoá *.log và **/*.tmp, __init__, snake_case, /tmp/_cache/file_')
  expect(trimSnippet('**đậm** *nghiêng* __đậm hai__ _nghiêng hai_', 'x')).toBe('đậm nghiêng đậm hai nghiêng hai')
})

test('trimSnippet: chữ sát nhãn che giữ nguyên dấu; trích lồng, danh sách số, URL có ngoặc', () => {
  expect(trimSnippet('Key: [khoá bị che · 40 ký tự] - đã thu hồi', 'x')).toBe('Key: [khoá bị che · 40 ký tự] - đã thu hồi')
  expect(trimSnippet('[bí mật: x] > 5', 'x')).toBe('[bí mật: x] > 5')
  expect(trimSnippet('>> lồng\n1. một\n2) hai', 'x')).toBe('lồng một hai')
  expect(trimSnippet('xem [Foo](https://x.vn/Foo_(bar)) nhé', 'x')).toBe('xem Foo nhé')
})
