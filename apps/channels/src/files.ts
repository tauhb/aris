import { createHash, randomBytes } from 'node:crypto'
import { and, eq, gt, isNull, lt, or, sql } from 'drizzle-orm'
import { FILE_LINK } from '@aris/contracts/channels'
import { CUSTOMER_FOLDER, liveFile, openFile, schema } from '@aris/db'
import { SendError } from './adapters/types.ts'
import type { Deps } from './deps.ts'

const hash = (t: string) => createHash('sha256').update(t).digest('hex')
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/
/** Log email người nhắn: chỉ ký tự đầu và miền. */
export const maskEmail = (e: string) => { const [u = '', dom = ''] = e.split('@'); return `${u.slice(0, 1)}***@${dom}` }

/** Ảnh Zalo Bot gửi bằng sendPhoto (loại khác, kể cả SVG, đi nhánh chữ kèm link). */
export const ZALO_PHOTO_MIMES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp'])
/** Ảnh/âm thanh (Zalo tải ngay khi nhận): link ngắn. Tệp khác gửi bằng chữ kèm link (người nhận bấm sau): link dài hơn. */
export const FILE_LINK_DOC = { ttlMs: 86_400_000, maxUses: 10 } as const
export const linkLimits = (mime: string) => (ZALO_PHOTO_MIMES.has(mime) || mime.startsWith('audio/') ? FILE_LINK : FILE_LINK_DOC)
const MIME_RE = /^[\w.+-]+\/[\w.+-]+$/
/** Mime lưu trong DB không đúng dạng `loại/kiểu` thì trả octet-stream (không để chuỗi lạ vào header). */
export const safeMime = (m: string) => (MIME_RE.test(m) ? m : 'application/octet-stream')

/**
 * Tệp có được gửi ra kênh này không: có một tin gửi ra (`direction = 'out'`) của chính kênh trỏ tới tệp, tệp cùng space với kênh,
 * tệp của bot hội thoại/bot mặc định của kênh, và là
 *  - tài liệu thư mục `guest-docs` (bot hoặc người trực gửi), hoặc
 *  - tệp bot tạo (attach_file: `created_by` null, không thư mục) và tin đó do bot gửi. Giới hạn: không phân biệt được tệp bot tạo ở lượt này
 *    hay lượt trước (DB không ghi lượt tạo tệp); điều kiện "tin gửi ra của chính kênh do bot gửi" là chốt chặn.
 * Mọi điều kiện trong một câu (join), không tin dữ liệu ngoài DB. Trả mime của tệp (null nếu không được phép).
 */
async function allowed(d: Deps, channelId: string, fileId: string): Promise<{ mime: string } | null> {
  const m = schema.channelMessage, c = schema.channel, f = schema.file, t = schema.channelThread
  const [ok] = await d.sys.select({ mime: f.mime }).from(m)
    .innerJoin(c, eq(c.id, m.channelId)).innerJoin(t, eq(t.id, m.threadId)).innerJoin(f, eq(f.id, m.fileId))
    .where(and(
      eq(m.channelId, channelId), eq(t.channelId, channelId), eq(m.fileId, fileId), eq(m.direction, 'out'),
      eq(f.spaceId, c.spaceId), eq(f.orgId, c.orgId), liveFile,
      or(eq(f.botId, t.botId), eq(f.botId, c.defaultBotId)),
      or(eq(f.folder, CUSTOMER_FOLDER), and(isNull(f.folder), isNull(f.createdBy), eq(m.sender, 'bot'))),
    )).limit(1)
  return ok ?? null
}

/**
 * Link tạm cho một tệp sắp gửi qua Zalo Bot (nền tảng chỉ nhận ảnh/thoại bằng URL công khai; tệp khác gửi chữ kèm link).
 * Token 32 byte ngẫu nhiên, DB chỉ lưu sha256. Ảnh/âm thanh: FILE_LINK (10 phút, 3 lượt); tệp khác: FILE_LINK_DOC (24 giờ, 10 lượt) — theo mime trong DB.
 * Giờ lấy theo `now()` của Postgres (giả định: đồng hồ DB là chuẩn; mọi tiến trình so cùng một đồng hồ). Tệp không được phép: SendError permanent.
 */
export async function createFileLink(d: Deps, p: { channelId: string; orgId: string; fileId: string; long?: boolean }): Promise<string> {
  const ok = await allowed(d, p.channelId, p.fileId)
  if (!ok) throw new SendError('permanent', 'bad_request', 'Tệp không được phép gửi qua kênh này')
  // long: chữ kèm link (Instagram tệp không phải ảnh), người nhận bấm sau: 24 giờ / 10 lượt.
  const lim = p.long ? FILE_LINK_DOC : linkLimits(ok.mime)
  const token = randomBytes(32).toString('base64url')
  const l = schema.channelFileLink
  await d.sys.insert(l).values({ tokenHash: hash(token), orgId: p.orgId, channelId: p.channelId, fileId: p.fileId, maxUses: lim.maxUses,
    expiresAt: sql`now() + make_interval(secs => ${lim.ttlMs / 1000})` })
  // Dọn link đã hết hạn (rẻ, có chỉ mục expires_at); lỗi thì bỏ qua.
  await d.sys.delete(l).where(lt(l.expiresAt, sql`now()`)).catch(() => {})
  return `${d.env.publicUrl}/f/${token}`
}

/**
 * Một câu nguyên tử: `UPDATE channel_file_link SET uses = uses + 1 WHERE token_hash = $1 AND expires_at > now() AND uses < max_uses RETURNING …`
 * (hai lượt tải cùng lúc không vượt trần). Rồi kiểm lại tệp còn được phép (space, thư mục) lúc phục vụ.
 * Sai định dạng, không có, hết hạn, quá lượt, không còn được phép → null (route trả 404 trống, như nhau).
 */
export async function serveFileLink(d: Deps, token: string): Promise<{ name: string; mime: string; size: number; body: AsyncGenerator<Buffer> } | null> {
  if (!TOKEN_RE.test(token)) return null
  const l = schema.channelFileLink
  const [row] = await d.sys.update(l).set({ uses: sql`${l.uses} + 1` })
    .where(and(eq(l.tokenHash, hash(token)), gt(l.expiresAt, sql`now()`), lt(l.uses, l.maxUses)))
    .returning({ fileId: l.fileId, channelId: l.channelId })
  if (!row || !await allowed(d, row.channelId, row.fileId)) return null
  const file = await openFile((fn) => d.sys.transaction(fn), d.master, row.fileId)
  return file ? { name: file.meta.name, mime: file.meta.mime, size: file.meta.size, body: file.read() } : null
}

/** HEAD: cùng điều kiện như serveFileLink nhưng chỉ đọc (không tăng `uses`, không giải mã tệp). */
export async function peekFileLink(d: Deps, token: string): Promise<{ name: string; mime: string; size: number } | null> {
  if (!TOKEN_RE.test(token)) return null
  const l = schema.channelFileLink, f = schema.file
  const [row] = await d.sys.select({ fileId: l.fileId, channelId: l.channelId, name: f.name, mime: f.mime, size: f.size }).from(l).innerJoin(f, eq(f.id, l.fileId))
    .where(and(eq(l.tokenHash, hash(token)), gt(l.expiresAt, sql`now()`), lt(l.uses, l.maxUses)))
  if (!row || !await allowed(d, row.channelId, row.fileId)) return null
  return { name: row.name, mime: row.mime, size: row.size }
}
