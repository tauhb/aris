import { createHash } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { schema } from '@aris/db'
import { createFileLink, maskEmail, safeMime, serveFileLink } from '../src/files.ts'
import { contentDisposition } from '../src/server.ts'
import type { Harness } from './harness.ts'
import { seedFile, startZaloBotHarness, type ZaloBotHarness } from './zalo-bot-harness.ts'

let z: ZaloBotHarness, h: Harness, zbChannel: string
beforeAll(async () => { z = await startZaloBotHarness(); h = z.h; zbChannel = z.zbChannel })
afterAll(async () => { await z.close() })

/** Link hết hạn: lùi giờ tạo/hết hạn của dòng (giờ link theo now() của Postgres, đồng hồ tiêm vào không dùng). */
const expire = (token: string) => h.db.update(schema.channelFileLink).set({ createdAt: sql`now() - interval '2 days'`, expiresAt: sql`now() - interval '1 second'` })
  .where(eq(schema.channelFileLink.tokenHash, createHash('sha256').update(token).digest('hex')))
const get = async (url: string, method = 'GET') => {
  const r = await fetch(url, { method })
  return { status: r.status, type: r.headers.get('content-type'), headers: Object.fromEntries(r.headers), body: Buffer.from(await r.arrayBuffer()) }
}

test('link tạm: tải được đúng tệp tối đa 3 lần trong 10 phút; lần 4, quá hạn, sai token → 404 trống; DB chỉ có băm', async () => {
  const fileId = await seedFile(h, zbChannel, { name: 'áo mới.png', mime: 'image/png', folder: 'guest-docs', data: Buffer.from('PNG') })
  const url = await createFileLink(h.d, { channelId: zbChannel, orgId: 'o1', fileId })
  expect(url.startsWith(`${z.pub}/f/`)).toBe(true)
  const token = url.split('/f/')[1]!
  expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/)
  const [row] = await h.db.select().from(schema.channelFileLink)
  expect(row!.tokenHash).toBe(createHash('sha256').update(token).digest('hex'))
  expect(JSON.stringify(row)).not.toContain(token)
  expect(row!.expiresAt.getTime() - row!.createdAt.getTime()).toBe(600_000)
  expect(row!.maxUses).toBe(3)
  // HEAD không tốn lượt: 5 lần HEAD rồi vẫn tải được đủ 3 lần.
  for (let i = 0; i < 5; i++) {
    const r = await get(url, 'HEAD')
    expect([r.status, r.type, r.headers['content-length'], r.body.length]).toEqual([200, 'image/png', '3', 0])
  }
  expect((await h.db.select().from(schema.channelFileLink))[0]!.uses).toBe(0)
  // content-length của HEAD là cỡ bản rõ (khớp số byte GET trả), không phải cỡ bản mã trong DB.
  const big = await seedFile(h, zbChannel, { name: 'ảnh.png', mime: 'image/png', folder: 'guest-docs', data: Buffer.from('ảnh '.repeat(500)) })
  const bigUrl = await createFileLink(h.d, { channelId: zbChannel, orgId: 'o1', fileId: big })
  const hd = await get(bigUrl, 'HEAD'), gt = await get(bigUrl)
  expect(Number(hd.headers['content-length'])).toBe(gt.body.length)
  expect(gt.body.length).toBe(Buffer.from('ảnh '.repeat(500)).length)
  for (let i = 0; i < 3; i++) {
    const r = await get(url)
    expect(r.status).toBe(200); expect(r.type).toBe('image/png'); expect(r.body.toString()).toBe('PNG')
    expect(r.headers['cache-control']).toBe('no-store'); expect(r.headers['x-content-type-options']).toBe('nosniff')
    expect(r.headers['content-disposition']).toBe(`inline; filename="_o m_i.png"; filename*=UTF-8''${encodeURIComponent('áo mới.png')}`)
  }
  const gone = await get(url)
  expect([gone.status, gone.body.length, gone.type]).toEqual([404, 0, null])
  expect((await get(url, 'HEAD')).status).toBe(404)
  const url2 = await createFileLink(h.d, { channelId: zbChannel, orgId: 'o1', fileId })
  await expire(url2.split('/f/')[1]!)
  expect((await get(url2, 'HEAD')).status).toBe(404)
  const late = await get(url2)
  expect([late.status, late.body.length]).toEqual([404, 0])
  for (const bad of ['A'.repeat(43), 'ngan', 'A'.repeat(44), '%00']) {
    const r = await get(`${z.pub}/f/${bad}`)
    expect([r.status, r.body.length]).toEqual([404, 0])
  }
  expect(await serveFileLink(h.d, token)).toBeNull()
})

test('chỉ tệp được phép: tệp space khác, tệp không thuộc tin gửi ra của kênh, tệp thường do người tải lên → createFileLink ném, không tạo dòng', async () => {
  const before = (await h.db.select().from(schema.channelFileLink)).length
  const other = await seedFile(h, zbChannel, { name: 'x.png', mime: 'image/png', spaceId: 's2', folder: 'guest-docs' })
  await expect(createFileLink(h.d, { channelId: zbChannel, orgId: 'o1', fileId: other })).rejects.toThrow()
  // Tệp ở space khác dù có tin gửi ra trỏ tới (dữ liệu hỏng/giả mạo) cũng bị từ chối.
  const forged = await seedFile(h, zbChannel, { name: 'y.png', mime: 'image/png', spaceId: 's2', folder: 'guest-docs', out: true })
  await expect(createFileLink(h.d, { channelId: zbChannel, orgId: 'o1', fileId: forged })).rejects.toThrow()
  const noMsg = await seedFile(h, zbChannel, { name: 'z.png', mime: 'image/png', folder: 'guest-docs', out: false })
  await expect(createFileLink(h.d, { channelId: zbChannel, orgId: 'o1', fileId: noMsg })).rejects.toThrow()
  const plain = await seedFile(h, zbChannel, { name: 'noi-bo.pdf', mime: 'application/pdf' })
  await expect(createFileLink(h.d, { channelId: zbChannel, orgId: 'o1', fileId: plain })).rejects.toThrow()
  // Kênh khác (Telegram c1) không xin được link cho tệp của tin kênh Zalo Bot.
  const ok = await seedFile(h, zbChannel, { name: 'ok.png', mime: 'image/png', folder: 'guest-docs' })
  await expect(createFileLink(h.d, { channelId: 'c1', orgId: 'o1', fileId: ok })).rejects.toThrow()
  expect((await h.db.select().from(schema.channelFileLink)).length).toBe(before)
  for (const id of [other, forged, noMsg, plain]) expect(await h.db.select().from(schema.channelFileLink).where(eq(schema.channelFileLink.fileId, id))).toEqual([])
})

test('tệp bot tạo trong lượt (không thư mục, createdBy null, tin của bot) được phép; cùng tệp đó trong tin người trực thì không', async () => {
  const botFile = await seedFile(h, zbChannel, { name: 'bao-gia.pdf', mime: 'application/pdf', createdBy: null, sender: 'bot' })
  expect(await createFileLink(h.d, { channelId: zbChannel, orgId: 'o1', fileId: botFile })).toMatch(/\/f\/[A-Za-z0-9_-]{43}$/)
  const staffFile = await seedFile(h, zbChannel, { name: 'bao-gia-2.pdf', mime: 'application/pdf', createdBy: null, sender: 'staff' })
  await expect(createFileLink(h.d, { channelId: zbChannel, orgId: 'o1', fileId: staffFile })).rejects.toThrow()
})

test('link đã tạo nhưng tệp bị gỡ khỏi thư mục guest-docs → 404 (kiểm lại lúc phục vụ)', async () => {
  const fileId = await seedFile(h, zbChannel, { name: 'doi.png', mime: 'image/png', folder: 'guest-docs' })
  const url = await createFileLink(h.d, { channelId: zbChannel, orgId: 'o1', fileId })
  await h.db.update(schema.file).set({ folder: null }).where(eq(schema.file.id, fileId))
  expect((await get(url)).status).toBe(404)
})

test('tệp không phải ảnh/âm thanh (gửi chữ kèm link): link sống 24 giờ, 10 lượt; ảnh SVG cũng vậy', async () => {
  const fileId = await seedFile(h, zbChannel, { name: 'bang-gia.pdf', mime: 'application/pdf', folder: 'guest-docs', data: Buffer.from('%PDF') })
  const url = await createFileLink(h.d, { channelId: zbChannel, orgId: 'o1', fileId })
  const token = url.split('/f/')[1]!
  const [row] = await h.db.select().from(schema.channelFileLink).where(eq(schema.channelFileLink.tokenHash, createHash('sha256').update(token).digest('hex')))
  expect([row!.expiresAt.getTime() - row!.createdAt.getTime(), row!.maxUses]).toEqual([86_400_000, 10])
  for (let i = 0; i < 10; i++) expect((await get(url)).status).toBe(200)
  expect((await get(url)).status).toBe(404)
  const svg = await seedFile(h, zbChannel, { name: 'logo.svg', mime: 'image/svg+xml', folder: 'guest-docs' })
  await createFileLink(h.d, { channelId: zbChannel, orgId: 'o1', fileId: svg })
  expect((await h.db.select().from(schema.channelFileLink).where(eq(schema.channelFileLink.fileId, svg)))[0]!.maxUses).toBe(10)
  // CHECK: uses không vượt max_uses, max_uses chỉ 3 hoặc 10.
  await expect(h.db.update(schema.channelFileLink).set({ uses: 11 }).where(eq(schema.channelFileLink.fileId, fileId))).rejects.toThrow()
  await expect(h.db.update(schema.channelFileLink).set({ maxUses: 50 }).where(eq(schema.channelFileLink.fileId, fileId))).rejects.toThrow()
})

test('header tệp: mime lạ → octet-stream; tên bỏ ký tự điều khiển, có filename ASCII dự phòng', async () => {
  expect(safeMime('image/png')).toBe('image/png')
  expect(safeMime('text/html\r\nx-evil: 1')).toBe('application/octet-stream')
  expect(safeMime('khong-hop-le')).toBe('application/octet-stream')
  expect(contentDisposition('a\r\nb"c\\.pdf')).toBe(`inline; filename="ab_c_.pdf"; filename*=UTF-8''${encodeURIComponent('ab"c\\.pdf')}`)
  expect(contentDisposition('\u0001')).toBe(`inline; filename="tep"; filename*=UTF-8''tep`)
  const fileId = await seedFile(h, zbChannel, { name: 'x\ny.bin', mime: 'not a mime', folder: 'guest-docs' })
  const r = await get(await createFileLink(h.d, { channelId: zbChannel, orgId: 'o1', fileId }))
  expect([r.status, r.type, r.headers['content-disposition']]).toEqual([200, 'application/octet-stream', `inline; filename="xy.bin"; filename*=UTF-8''xy.bin`])
})

test('maskEmail: chỉ ký tự đầu và miền', () => {
  expect(maskEmail('lan@anphat.vn')).toBe('l***@anphat.vn')
  expect(maskEmail('khong-email')).toBe('k***@')
})
