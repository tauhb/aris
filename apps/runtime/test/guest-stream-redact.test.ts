import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { listEvents, putSecret, schema, sealChannelCredential } from '@aris/db'
import { startGroupHarness } from './helpers/group-harness.ts'

let h: Awaited<ReturnType<typeof startGroupHarness>>
const SECRET = 'MKHO-SECRET-1234'
beforeAll(async () => {
  h = await startGroupHarness()
  await h.db.insert(schema.channel).values({ id: 'c1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', kind: 'telegram', name: 'Shop An Phát', defaultBotId: 'b1', autoReplyStrangers: true,
    credential: sealChannelCredential(h.master, 'c1', { kind: 'telegram', token: 't', webhookSecret: 's' }) })
  await h.db.insert(schema.channelContact).values({ id: 'k1', orgId: 'o1', channelId: 'c1', externalId: '501', displayName: 'Chị Hạnh', state: 'allowed' })
  await h.db.insert(schema.channelThread).values({ id: 'ct1', orgId: 'o1', channelId: 'c1', kind: 'direct', externalId: '501', contactId: 'k1', botId: 'b1' })
  await h.db.transaction((tx) => putSecret(tx, h.master, { spaceId: 's1', name: 'ma-kho', value: SECRET, createdBy: 'u1' }))
})
afterAll(async () => { await h?.close() })

test('thread.progress của lượt khách không lộ bí mật của space, kể cả khi model trả bí mật cắt ngang hai mẩu', async () => {
  // Loại kênh (telegram ở trên) không liên quan: đường khách của widget dùng cùng GuestTurns và thread 'channel'.
  // Mock nghỉ 600 ms sau cụm đầu (> flushMs 120 ms của projector) nên cụm đầu được ghi trước (lần ghi không-cuối, qua streamCut), không dồn với cụm sau.
  // Mock cắt luồng theo cụm 64 ký tự: đệm để bí mật nằm vắt qua ranh mẩu thứ nhất và thứ hai.
  const lead = 'Dạ mã kho của chị là: '.padEnd(64 - 'MKHO-'.length, '.')
  const reply = `${lead}${SECRET} nhé, chị cần gì thêm cứ nhắn em ạ.`
  expect(reply.indexOf(SECRET)).toBeLessThan(64)
  expect(reply.indexOf(SECRET) + SECRET.length).toBeGreaterThan(64)
  h.mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.includes('<guest_message') && r.lastUserText.includes('mã kho?'), reply: { text: reply }, pauseAfterFirstChunkMs: 600 })
  const r = await h.rt.guest.run({ botId: 'b1', channelThreadId: 'ct1', docsOnly: false, text: '[Tin mới từ khách trên kênh Shop An Phát.]\n\n<guest_message from="Chị Hạnh">\nmã kho?\n</guest_message>' })
  expect(r.status).toBe('ok')
  const [ct] = await h.db.select().from(schema.channelThread).where(eq(schema.channelThread.id, 'ct1'))
  const evs = await h.db.transaction((tx) => listEvents(tx, h.master, { threadId: ct!.arisThreadId!, afterSeq: 0, limit: 1000 }))
  const streamed = evs.flatMap((e) => (e.event.type === 'thread.progress' ? [e.event.delta] : [])).join('')
  const deltas = evs.flatMap((e) => (e.event.type === 'thread.progress' ? [e.event.delta] : []))
  expect(deltas.length).toBeGreaterThanOrEqual(2)
  // Lần ghi không-cuối đầu tiên phải giữ lại phần đầu dở của bí mật (cụm đầu kết thúc ngay giữa bí mật).
  expect(deltas[0]).not.toContain('MKHO')
  expect(deltas[0]!.length).toBeGreaterThan(0)
  for (let k = 6; k <= SECRET.length; k++) expect(streamed).not.toContain(SECRET.slice(SECRET.length - k))
  expect(streamed).not.toContain(SECRET.slice(0, 6))
  expect(JSON.stringify(evs)).not.toContain(SECRET)
  expect(r.status === 'ok' && r.text).not.toContain(SECRET)
})
