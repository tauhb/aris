import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { readFile, schema, sealChannelCredential } from '@aris/db'
import { TINY_PNG } from '@aris/testkit'
import type { ChannelAdapter } from '../src/adapters/types.ts'
import { LookupRetry } from '../src/adapters/types.ts'
import { attachInbound, enrichInbound, fetchMedia, mediaUrlOk, refreshContact } from '../src/guest-media.ts'
import { ingest } from '../src/ingest.ts'
import { startHarness, type Harness } from './harness.ts'

let h: Harness, media = '', profileCalls = 0, profileMode: 'ok' | 'retry' = 'ok'
const big = Buffer.alloc(11 * 1024 * 1024, 1)
beforeAll(async () => {
  h = await startHarness()
  const s = createServer((req, res) => {
    if (req.url === '/big.png') { res.writeHead(200, { 'content-type': 'image/png' }); return res.end(big) }
    res.writeHead(200, { 'content-type': 'image/png' }); res.end(TINY_PNG)
  })
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()))
  media = `http://127.0.0.1:${(s.address() as AddressInfo).port}`
  h.d.mediaLocal = true
  await h.db.insert(schema.channel).values({ id: 'ms1', orgId: 'o1', spaceId: 's1', ownerId: 'lan', kind: 'messenger', name: 'An Phát Shop', defaultBotId: 'b1', autoReplyStrangers: true,
    credential: sealChannelCredential(h.master, 'ms1', { kind: 'messenger', pageId: '1001', pageToken: 'p' }), externalRef: '1001' })
  const real = h.d.adapters.forChannel
  h.d.adapters = { ...h.d.adapters, forChannel: (ch) => (ch.kind !== 'messenger' ? real(ch) : ({ kind: 'messenger', verify: async () => ({ externalRef: '1001', name: 'x' }), start: async () => {}, stop: async () => {}, leave: async () => {},
    send: async () => ({ externalId: 'x' }),
    profile: async () => { profileCalls++; if (profileMode === 'retry') throw new LookupRetry('4'); return { name: 'Chị Hạnh', avatarUrl: `${media}/a.png` } } }) as ChannelAdapter) }
})
afterAll(async () => { await h.close() })

const ev = (ext: string, mid: string, o: { image?: string } = {}) => ({ type: 'message' as const, message: { thread: { kind: 'direct' as const, externalId: ext }, from: { externalId: ext, name: 'Khách Messenger', provisional: true },
  externalId: mid, text: o.image ? '[Ảnh]' : 'Shop ơi', mentionsBot: true, at: h.now(), ...(o.image ? { attachments: [{ url: o.image, kind: 'image' as const }] } : {}) } })
const contact = async (ext: string) => (await h.db.select().from(schema.channelContact).where(and(eq(schema.channelContact.channelId, 'ms1'), eq(schema.channelContact.externalId, ext))))[0]!

test('chỉ tải https từ miền CDN Meta/Zalo; http 127.0.0.1 chỉ khi mediaLocal', () => {
  expect(mediaUrlOk('https://scontent.xx.fbcdn.net/v/a.jpg')).toBe(true)
  expect(mediaUrlOk('https://s240-ava-talk.zadn.vn/a.jpg')).toBe(true)
  expect(mediaUrlOk('https://evil.example/fbcdn.net.jpg')).toBe(false)
  expect(mediaUrlOk('http://scontent.xx.fbcdn.net/a.jpg')).toBe(false)
  expect(mediaUrlOk('https://user:pw@scontent.fbcdn.net/a.jpg')).toBe(false)
  expect(mediaUrlOk('http://127.0.0.1:9/a.png')).toBe(false)
  expect(mediaUrlOk('http://127.0.0.1:9/a.png', { local: true })).toBe(true)
})

test('tệp quá 10 MB: bỏ', async () => {
  expect(await fetchMedia(h.d, `${media}/big.png`)).toBeNull()
  expect((await fetchMedia(h.d, `${media}/a.png`))!.data.equals(TINY_PNG)).toBe(true)
})

test('khách nhắn lần đầu: tên và ảnh đại diện lấy từ nền tảng, ảnh lưu thư mục guest-uploads; trong 7 ngày không hỏi lại; sau 7 ngày hỏi lại', async () => {
  await ingest(h.d, 'ms1', ev('psid-a', 'mid-1'))
  await enrichInbound(h.d, 'ms1', ev('psid-a', 'mid-1'))
  const k = await contact('psid-a')
  expect(k).toMatchObject({ displayName: 'Chị Hạnh', profileAt: h.now() })
  const f = await h.db.transaction((tx) => readFile(tx, h.master, k.avatarFileId!))
  expect(f).toMatchObject({ mime: 'image/png', createdBy: null })
  expect((await h.db.select({ folder: schema.file.folder }).from(schema.file).where(eq(schema.file.id, k.avatarFileId!)))[0]!.folder).toBe('guest-uploads')
  await refreshContact(h.d, 'ms1', 'psid-a')
  expect(profileCalls).toBe(1)
  h.advance(7 * 86_400_000 + 1)
  await refreshContact(h.d, 'ms1', 'psid-a')
  expect(profileCalls).toBe(2)
  // Ảnh cũ bị xoá, chỉ giữ ảnh mới.
  expect(await h.db.select().from(schema.file).where(eq(schema.file.id, k.avatarFileId!))).toEqual([])
})

test('lỗi tạm khi lấy hồ sơ: không đánh dấu, lần sau hỏi lại', async () => {
  profileMode = 'retry'
  await ingest(h.d, 'ms1', ev('psid-b', 'mid-2'))
  await refreshContact(h.d, 'ms1', 'psid-b')
  expect((await contact('psid-b')).profileAt).toBeNull()
  profileMode = 'ok'
})

test('ảnh khách gửi: tải về, gắn vào tin; host lạ hoặc tin không có thì bỏ', async () => {
  const e = ev('psid-c', 'mid-3', { image: `${media}/khach.png` })
  await ingest(h.d, 'ms1', e)
  await enrichInbound(h.d, 'ms1', e)
  const [m] = await h.db.select().from(schema.channelMessage).where(eq(schema.channelMessage.externalId, 'mid-3'))
  expect(m!.fileId).toBeTruthy()
  expect(await attachInbound(h.d, 'ms1', { threadExternalId: 'psid-c', messageExternalId: 'mid-3', url: `${media}/khach.png` })).toBe(false) // đã có tệp
  expect(await attachInbound(h.d, 'ms1', { threadExternalId: 'psid-c', messageExternalId: 'khong-co', url: `${media}/khach.png` })).toBe(false)
  h.d.mediaLocal = false
  await ingest(h.d, 'ms1', ev('psid-c', 'mid-4', { image: `${media}/khach.png` }))
  expect(await attachInbound(h.d, 'ms1', { threadExternalId: 'psid-c', messageExternalId: 'mid-4', url: `${media}/khach.png` })).toBe(false)
  h.d.mediaLocal = true
})

test('review cuối M6: xoá kênh xoá luôn tệp guest-uploads (ảnh khách gửi, ảnh đại diện) của kênh', async () => {
  const { removeChannel } = await import('../src/internal.ts')
  const msgFiles = (await h.db.select({ f: schema.channelMessage.fileId }).from(schema.channelMessage).where(eq(schema.channelMessage.channelId, 'ms1'))).flatMap((r) => (r.f ? [r.f] : []))
  const avatars = (await h.db.select({ f: schema.channelContact.avatarFileId }).from(schema.channelContact).where(eq(schema.channelContact.channelId, 'ms1'))).flatMap((r) => (r.f ? [r.f] : []))
  const ids = [...msgFiles, ...avatars]
  expect(msgFiles.length).toBeGreaterThan(0)
  expect(avatars.length).toBeGreaterThan(0)
  const before = await h.db.select({ id: schema.file.id }).from(schema.file)
  await removeChannel(h.d, 'ms1')
  const after = await h.db.select({ id: schema.file.id }).from(schema.file)
  expect(after.filter((f) => ids.includes(f.id))).toEqual([])
  expect(after.length).toBe(before.length - new Set(ids).size)
})
