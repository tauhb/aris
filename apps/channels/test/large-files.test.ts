// Việc 4: tệp bot gửi tới 50 MB ra kênh ngoài; mỗi kênh một trần, vượt trần thì không giải mã, không gọi mạng.
import { createHash, randomBytes } from 'node:crypto'
import { desc, eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { CHAT_FILE_BYTES, saveFile, schema } from '@aris/db'
import { channelFileMax, ChannelKindZ, sendFailText } from '@aris/contracts/channels'
import type { OutMessage } from '../src/adapters/types.ts'
import { createFileLink } from '../src/files.ts'
import { enqueue, insertMessage, loadChannel } from '../src/store.ts'
import { startZaloBotHarness, type ZaloBotHarness } from './zalo-bot-harness.ts'
import type { Harness } from './harness.ts'

const MB = 1 << 20
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')
let z: ZaloBotHarness, h: Harness
beforeAll(async () => { z = await startZaloBotHarness(); h = z.h })
afterAll(async () => { await z.close() })

/** Tệp bot tạo (attach_file) kèm tin gửi ra đã vào hàng đợi của kênh. */
async function botSends(channelId: string, data: Buffer, ext: string) {
  const f = await saveFile((fn) => h.db.transaction(fn), h.master, { botId: 'b1', name: `${ext}.pdf`, mime: 'application/pdf', size: data.length, createdBy: null, maxBytes: CHAT_FILE_BYTES }, (async function* () { yield data })())
  const ch = (await loadChannel(h.db, channelId))!
  await h.db.insert(schema.channelThread).values({ orgId: 'o1', channelId, kind: 'direct', externalId: ext, botId: 'b1' })
  const [th] = await h.db.select().from(schema.channelThread).where(eq(schema.channelThread.externalId, ext))
  await h.db.transaction(async (tx) => { const id = await insertMessage(tx, h.master, { ch, threadId: th!.id, direction: 'out', sender: 'bot', fileId: f.id }); await enqueue(tx, ch, id!, h.now()) })
  return f.id
}
const lastJob = async () => (await h.db.select().from(schema.channelOutbox).orderBy(desc(schema.channelOutbox.createdAt), desc(schema.channelOutbox.id)).limit(1))[0]!
/** Ghi lại thứ adapter thật nhận được, rồi để nó gửi như thường. */
async function sendNext() {
  const real = h.d.adapters, got: OutMessage[] = []
  h.d.adapters = { ...real, forChannel: (ch) => { const a = real.forChannel(ch); return Object.assign(Object.create(a), { send: (...p: Parameters<typeof a.send>) => { got.push(p[1]); return a.send(...p) } }) } }
  try { h.advance(1000); await h.outbox.tick() } finally { h.d.adapters = real }
  return got
}

test('trần theo kênh: Telegram và email 20 MB, kênh khác giữ 10 MB', () => {
  expect(Object.fromEntries(ChannelKindZ.options.map((k) => [k, channelFileMax(k) / MB]))).toEqual({
    telegram: 20, email: 20, zalo_personal: 10, zalo_bot: 10, slack: 10, lark: 10, messenger: 10, instagram: 10, zalo_oa: 10, web_widget: 10,
  })
  expect(sendFailText('too_large')).toBe('Tệp quá lớn để gửi qua kênh này')
})

test('Telegram: tệp 20 MB đi nguyên vẹn', async () => {
  const data = randomBytes(20 * MB)
  await botSends('c1', data, 'tg-20')
  const got = await sendNext()
  expect((await lastJob()).state).toBe('sent')
  expect(sha((got[0] as { file: { data: Buffer } }).file.data)).toBe(sha(data))
  expect(h.tg.sent.at(-1)).toMatchObject({ method: 'sendDocument', fileName: 'tg-20.pdf' })
}, 60_000)

test('vượt trần: failed ngay, không gọi nền tảng, không thử lại, không giải mã', async () => {
  const id = await botSends(z.zbChannel, randomBytes(10 * MB + 1), 'zb-over')
  // Mất mảnh mà vẫn ra đúng mã lỗi: đường này không đọc nội dung.
  await h.db.delete(schema.fileChunk).where(eq(schema.fileChunk.fileId, id))
  const got = await sendNext()
  expect(got).toEqual([])
  const j = await lastJob()
  expect([j.state, j.lastError, j.attempts]).toEqual(['failed', 'too_large', 1])
})

test('kênh Thành viên: tệp vượt trần thì gửi một câu kèm link mở Aris, không im lặng', async () => {
  const audience = (v: 'member' | 'guest') => h.db.update(schema.channel).set({ audience: v }).where(eq(schema.channel.id, 'c1'))
  await audience('member')
  try {
    await botSends('c1', randomBytes(20 * MB + 1), 'tg-over')
    const got = await sendNext()
    expect(got).toEqual([{ text: `Tệp tg-over.pdf quá lớn để gửi qua kênh này. Mở Aris để tải.\n${h.d.env.baseUrl}/app/b1` }])
    expect((await lastJob()).state).toBe('sent')
  } finally { await audience('guest') }
  // Kênh Khách không nhận link vào Aris: vẫn đánh lỗi để người trực thấy.
  await botSends('c1', randomBytes(20 * MB + 1), 'tg-over-guest')
  expect(await sendNext()).toEqual([])
  expect([(await lastJob()).state, (await lastJob()).lastError]).toEqual(['failed', 'too_large'])
}, 60_000)

test('link tạm 50 MB: tải về khớp sha256; HEAD không tốn lượt', async () => {
  const data = randomBytes(50 * MB)
  const id = await botSends(z.zbChannel, data, 'zb-link')
  const url = await createFileLink(h.d, { channelId: z.zbChannel, orgId: 'o1', fileId: id })
  const head = await fetch(url, { method: 'HEAD' })
  expect([head.status, head.headers.get('content-length')]).toEqual([200, String(data.length)])
  expect((await h.db.select().from(schema.channelFileLink).where(eq(schema.channelFileLink.fileId, id)))[0]!.uses).toBe(0)
  const r = await fetch(url)
  expect(r.headers.get('content-length')).toBe(String(data.length))
  expect(sha(Buffer.from(await r.arrayBuffer()))).toBe(sha(data))
}, 60_000)

test('tệp trong thùng rác: link đã phát, HEAD, link mới và hàng đợi đều bị từ chối; khôi phục thì dùng lại được', async () => {
  // Gửi hết tin còn chờ của test trước để lượt dưới đúng là tin này.
  await sendNext(); await sendNext()
  const id = await botSends(z.zbChannel, Buffer.from('%PDF-1'), 'zb-trash')
  const url = await createFileLink(h.d, { channelId: z.zbChannel, orgId: 'o1', fileId: id })
  const bin = (at: Date | null) => h.db.update(schema.file).set({ deletedAt: at }).where(eq(schema.file.id, id))
  await bin(new Date())
  expect([(await fetch(url)).status, (await fetch(url, { method: 'HEAD' })).status]).toEqual([404, 404])
  await expect(createFileLink(h.d, { channelId: z.zbChannel, orgId: 'o1', fileId: id })).rejects.toThrow('không được phép')
  expect(await sendNext()).toEqual([])
  expect([(await lastJob()).state, (await lastJob()).lastError]).toEqual(['failed', 'gone'])
  await bin(null)
  expect((await fetch(url)).status).toBe(200)
})
