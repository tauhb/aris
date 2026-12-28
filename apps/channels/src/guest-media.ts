import { and, eq, isNull } from 'drizzle-orm'
import { REPLY_WINDOW } from '@aris/contracts/channels'
import { GUEST_FOLDER, MAX_FILE_BYTES, putFile, schema } from '@aris/db'
import { LookupRetry, type InboundEvent } from './adapters/types.ts'
import { TG_FILE } from './adapters/telegram.ts'
import type { Deps } from './deps.ts'
import { insertMessage, loadChannel } from './store.ts'

/** Miền CDN của Meta và Zalo (ảnh khách gửi, ảnh đại diện). Chỉ tải https từ đây. Kiểm lại danh sách khi kiểm thật. */
export const MEDIA_HOSTS = ['fbcdn.net', 'fbsbx.com', 'cdninstagram.com', 'facebook.com', 'zdn.vn', 'zadn.vn', 'zalo.me', 'zaloapp.com']
const AVATAR_MAX = 2 * 1024 * 1024
const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'application/pdf': 'pdf', 'audio/ogg': 'ogg', 'audio/opus': 'opus', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/aac': 'aac', 'audio/wav': 'wav', 'audio/webm': 'webm' }
/** Miền riêng của Telegram (getFile): chỉ cho kênh Telegram, không thêm vào MEDIA_HOSTS. */
export const TELEGRAM_FILE_HOSTS = ['api.telegram.org']

export function mediaUrlOk(raw: string, o: { local?: boolean; hosts?: string[] } = {}): boolean {
  let u: URL
  try { u = new URL(raw) } catch { return false }
  if (u.username || u.password) return false
  if (o.local && u.protocol === 'http:' && u.hostname === '127.0.0.1') return true
  if (u.protocol !== 'https:') return false
  const host = u.hostname.toLowerCase()
  return [...MEDIA_HOSTS, ...(o.hosts ?? [])].some((m) => host === m || host.endsWith(`.${m}`))
}

/** Tải có trần kích thước (đọc từng phần), hạn 20 giây, theo tối đa 3 chuyển hướng và kiểm lại miền mỗi lần. Lỗi gì cũng trả null. */
/** hosts: miền thêm riêng cho lần tải này (Telegram). URL có thể chứa token: không bao giờ ghi vào log hay thông báo lỗi. */
export async function fetchMedia(d: Pick<Deps, 'mediaLocal'>, url: string, max = MAX_FILE_BYTES, hosts?: string[]): Promise<{ data: Buffer; mime: string } | null> {
  let cur = url
  for (let hop = 0; hop < 4; hop++) {
    if (!mediaUrlOk(cur, { local: !!d.mediaLocal, ...(hosts ? { hosts } : {}) })) return null
    let r: Response
    try { r = await fetch(cur, { redirect: 'manual', signal: AbortSignal.timeout(20_000) }) } catch { return null }
    if (r.status >= 300 && r.status < 400) { const loc = r.headers.get('location'); await r.body?.cancel().catch(() => {}); if (!loc) return null; cur = new URL(loc, cur).toString(); continue }
    if (!r.ok || !r.body) return null
    if (Number(r.headers.get('content-length') ?? 0) > max) { await r.body.cancel().catch(() => {}); return null }
    const parts: Buffer[] = []
    let n = 0
    for await (const c of r.body as unknown as AsyncIterable<Uint8Array>) { n += c.byteLength; if (n > max) return null; parts.push(Buffer.from(c)) }
    return { data: Buffer.concat(parts), mime: (r.headers.get('content-type') ?? 'application/octet-stream').split(';')[0]!.trim().toLowerCase() }
  }
  return null
}

/** Tên, ảnh đại diện khách: lần đầu và sau 7 ngày. Không có hồ sơ: đánh dấu đã hỏi (không hỏi mỗi tin). Lỗi tạm: để lần sau. */
export async function refreshContact(d: Deps, channelId: string, externalId: string): Promise<void> {
  const ch = await loadChannel(d.sys, channelId)
  if (!ch) return
  const K = schema.channelContact
  const [k] = await d.sys.select().from(K).where(and(eq(K.channelId, ch.id), eq(K.externalId, externalId)))
  if (!k || (k.profileAt && d.now().getTime() - k.profileAt.getTime() < REPLY_WINDOW.profileRefreshMs)) return
  let p: { name: string; avatarUrl: string | null } | null
  try { p = (await d.adapters.forChannel(ch).profile?.(externalId)) ?? null } catch (e) { if (e instanceof LookupRetry) return; p = null }
  let avatarFileId = k.avatarFileId
  if (p?.avatarUrl && ch.defaultBotId) {
    const img = await fetchMedia(d, p.avatarUrl, AVATAR_MAX)
    if (img && img.mime.startsWith('image/') && img.mime !== 'image/svg+xml') {
      const botId = ch.defaultBotId
      avatarFileId = (await d.sys.transaction((tx) => putFile(tx, d.master, { botId, name: `anh-dai-dien.${EXT[img.mime] ?? 'jpg'}`, mime: img.mime, data: img.data, createdBy: null, folder: GUEST_FOLDER }))).id
    }
  }
  await d.sys.update(K).set({ ...(p?.name ? { displayName: p.name.slice(0, 200) } : {}), avatarFileId, profileAt: d.now() }).where(eq(K.id, k.id))
  if (k.avatarFileId && k.avatarFileId !== avatarFileId) await d.sys.delete(schema.file).where(eq(schema.file.id, k.avatarFileId)).catch(() => {})
}

/** Ảnh/tệp khách gửi: tải về thư mục guest-uploads, gắn vào đúng tin vào (chưa có tệp). Tệp thuộc bot của hội thoại (chưa có thì bot mặc định). */
export async function attachInbound(d: Deps, channelId: string, p: { threadExternalId: string; messageExternalId: string; url: string; name?: string; kind?: 'image' | 'file' | 'audio' }): Promise<boolean> {
  const ch = await loadChannel(d.sys, channelId)
  if (!ch) return false
  const T = schema.channelThread, M = schema.channelMessage
  const [row] = await d.sys.select({ id: M.id, fileId: M.fileId, botId: T.botId }).from(M).innerJoin(T, eq(T.id, M.threadId))
    .where(and(eq(T.channelId, ch.id), eq(T.externalId, p.threadExternalId), eq(M.externalId, p.messageExternalId), eq(M.direction, 'in')))
  const botId = row?.botId ?? ch.defaultBotId
  if (!row || row.fileId || !botId) return false
  // Telegram: file_id → URL tải (có token) qua bộ nối; URL chỉ nằm trong biến cục bộ này.
  let url = p.url, hosts: string[] | undefined
  if (url.startsWith(TG_FILE)) {
    if (ch.kind !== 'telegram') return false
    const u = await d.adapters.forChannel(ch).fileUrl?.(url.slice(TG_FILE.length))
    if (!u) return false
    url = u; hosts = TELEGRAM_FILE_HOSTS
  }
  const got = await fetchMedia(d, url, MAX_FILE_BYTES, hosts)
  if (!got) return false
  const name = (p.name ?? `${p.kind === 'audio' ? 'tin-thoai' : 'anh-khach'}.${EXT[got.mime] ?? 'bin'}`).slice(0, 200)
  const f = await d.sys.transaction((tx) => putFile(tx, d.master, { botId, name, mime: got.mime, data: got.data, createdBy: null, folder: GUEST_FOLDER }))
  const done = await d.sys.update(M).set({ fileId: f.id }).where(and(eq(M.id, row.id), isNull(M.fileId))).returning({ id: M.id })
  if (!done.length) await d.sys.delete(schema.file).where(eq(schema.file.id, f.id))
  return done.length > 0
}

/**
 * NC4 Email: tệp đã có sẵn dữ liệu (không tải qua mạng, bỏ bước fetchMedia): lưu vào guest-uploads. Tệp đầu gắn vào tin vào của thư (nếu tin chưa có tệp);
 * các tệp sau thành tin vào riêng (chữ rỗng, mã `<rfc>:f<i>`) đứng ngay sau tin thư, như tệp widget. Kiểm tên, cỡ như mọi tệp khách.
 */
export async function attachData(d: Deps, channelId: string, p: { threadExternalId: string; messageExternalId: string; index: number; file: { data: Buffer; kind: 'image' | 'file' | 'audio'; name: string; mime: string } }): Promise<boolean> {
  const ch = await loadChannel(d.sys, channelId)
  if (!ch) return false
  const { file } = p
  if (!file.data.length || file.data.length > MAX_FILE_BYTES || file.mime === 'image/svg+xml') return false
  const T = schema.channelThread, M = schema.channelMessage
  const [row] = await d.sys.select({ id: M.id, fileId: M.fileId, botId: T.botId, threadId: M.threadId, contactId: M.contactId, at: M.createdAt }).from(M).innerJoin(T, eq(T.id, M.threadId))
    .where(and(eq(T.channelId, ch.id), eq(T.externalId, p.threadExternalId), eq(M.externalId, p.messageExternalId), eq(M.direction, 'in')))
  const botId = row?.botId ?? ch.defaultBotId
  if (!row || !botId) return false
  const name = (file.name.replace(/[\\/\u0000-\u001f]/g, '_').trim() || `tep-${p.index + 1}`).slice(0, 200)
  const f = await d.sys.transaction((tx) => putFile(tx, d.master, { botId, name, mime: file.mime.slice(0, 100), data: file.data, createdBy: null, folder: GUEST_FOLDER }))
  const first = row.fileId ? [] : await d.sys.update(M).set({ fileId: f.id }).where(and(eq(M.id, row.id), isNull(M.fileId))).returning({ id: M.id })
  if (first.length) return true
  const ok = await d.sys.transaction(async (tx) => insertMessage(tx, d.master, { ch, threadId: row.threadId, direction: 'in', sender: 'contact', contactId: row.contactId, fileId: f.id,
    externalId: `${p.messageExternalId}:f${p.index}`, mentionsBot: true, at: new Date(row.at.getTime() + 1 + p.index) }))
  if (!ok) await d.sys.delete(schema.file).where(eq(schema.file.id, f.id))
  return !!ok
}

/** Gọi sau khi webhook đã ghi tin và trả 200: hồ sơ khách rồi tệp đính kèm. Không bao giờ ném (lỗi chỉ ghi log, không có tên khách). */
export async function enrichInbound(d: Deps, channelId: string, ev: InboundEvent): Promise<void> {
  if (ev.type !== 'message') return
  const m = ev.message
  try {
    await refreshContact(d, channelId, m.from.externalId)
    for (const [i, a] of (m.attachments ?? []).entries()) {
      if (!m.externalId) continue
      if ('data' in a) await attachData(d, channelId, { threadExternalId: m.thread.externalId, messageExternalId: m.externalId, index: i, file: a })
      else await attachInbound(d, channelId, { threadExternalId: m.thread.externalId, messageExternalId: m.externalId, url: a.url, kind: a.kind, ...(a.name ? { name: a.name } : {}) })
    }
  } catch (e) { console.error(`[channels] lấy hồ sơ/tệp khách lỗi: kênh ${channelId} (${(e as Error).name})`) }
}

/** Kênh không gọi enrichInbound sẵn (Telegram, Zalo Bot, Zalo cá nhân): tin có đính kèm âm thanh thì tải tệp nền sau khi ghi tin (cho phiên âm). Không ném. */
export function enrichAudioLater(d: Deps, channelId: string, ev: InboundEvent, result: string): void {
  if (result === 'duplicate' || result === 'ignored' || ev.type !== 'message' || !ev.message.attachments?.some((a) => a.kind === 'audio' || 'data' in a)) return
  setImmediate(() => { void enrichInbound(d, channelId, ev).catch(() => console.error(`[channels] lấy tệp thoại lỗi: kênh ${channelId}`)) })
}
