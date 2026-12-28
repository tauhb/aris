import { createHash } from 'node:crypto'
import { ORPCError } from '@orpc/server'
import { and, desc, eq, inArray } from 'drizzle-orm'
import webpush from 'web-push'
import { notificationType } from '@aris/contracts'
import { open, orgKeyFor, schema, seal, type Db, type NotificationRow } from '@aris/db'
import type { AppDeps } from '../app.ts'
import { checkConnectorUrl, connectorFetch, ConnectorEgressDenied, validateConnectorUrl, type ConnectorEgress } from '../connector-egress.ts'
import type { DeliveryResult, NotificationAdapter } from './adapters.ts'

/** Khoá VAPID từ môi trường; thiếu thì kênh đẩy tự ẩn. */
export interface Vapid { publicKey: string; privateKey: string; subject: string }

/** Mỗi người giữ tối đa chừng này thiết bị, bỏ cái cũ nhất. */
const MAX_DEVICES = 10
/** Bằng tuổi thẻ: máy tắt quá một ngày thì lời báo không còn ý nghĩa. */
const TTL_SECONDS = 86_400

const t = schema.pushSubscription
const hashOf = (endpoint: string) => createHash('sha256').update(endpoint).digest('hex')
const aadOf = (hash: string) => `push_subscription:${hash}`

/** Hạn cho cả một lần gửi: endpoint do trình duyệt khai, máy chủ trả lời nhỏ giọt không được giữ worker thông báo. */
const SEND_TIMEOUT_MS = 10_000

export function pushAdapter(o: { db: Db; master: Buffer; vapid: Vapid; egress?: ConnectorEgress; fetch?: typeof connectorFetch; timeoutMs?: number }): NotificationAdapter {
  const egress = o.egress ?? {}, post = o.fetch ?? connectorFetch

  async function toDevice(row: typeof t.$inferSelect, n: NotificationRow): Promise<DeliveryResult> {
    const forget = async (): Promise<DeliveryResult> => { await o.db.delete(t).where(eq(t.id, row.id)); return 'drop' }
    try {
      const key = await orgKeyFor(o.db, o.master, row.orgId)
      const endpoint = open(key, row.endpointEnc, aadOf(row.endpointHash))
      try { validateConnectorUrl(endpoint, egress) } catch { return await forget() }
      const keys = JSON.parse(open(key, row.keysEnc, aadOf(row.endpointHash))) as { p256dh: string; auth: string }
      // Chỉ bốn trường này rời máy chủ: chữ hiện trên màn hình khoá và đi qua máy chủ push bên thứ ba.
      const payload = JSON.stringify({ title: n.title, body: n.body, link: n.link ?? '/app/waiting', tag: n.id })
      const req = webpush.generateRequestDetails({ endpoint, keys }, payload, { vapidDetails: o.vapid, TTL: TTL_SECONDS, urgency: notificationType(n.type)?.skipWhenResolved ? 'high' : 'normal' })
      // connectorFetch kiểm lại mọi IP rồi nối đúng IP đã kiểm (tên miền có thể đã trỏ vào mạng nội bộ), không theo chuyển hướng.
      const { status } = await post(endpoint, {
        method: req.method, headers: Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, String(v)])), body: req.body ?? undefined,
        timeoutMs: o.timeoutMs ?? SEND_TIMEOUT_MS, maxBytes: 1024,
      }, egress)
      if (status >= 200 && status < 300) {
        // Đã gửi: ghi mốc hỏng cũng không được gửi lại.
        await o.db.update(t).set({ lastOkAt: new Date() }).where(eq(t.id, row.id)).catch(() => {})
        return 'ok'
      }
      if (status === 404 || status === 410) return await forget()
      console.error('[notify] gửi push lỗi:', status)
      return status === 429 || status >= 500 ? 'retry' : 'drop'
    } catch (e) {
      // Không in endpoint hay lỗi gốc: endpoint là địa chỉ gửi được vào thiết bị của người dùng.
      console.error('[notify] gửi push lỗi:', e instanceof ConnectorEgressDenied ? 'địa chỉ bị chặn' : 'mạng hoặc khoá thiết bị')
      return 'retry'
    }
  }

  return {
    channel: 'push',
    async deliver(items) {
      const out: DeliveryResult[] = []
      for (const { notification: n } of items) {
        const rows = await o.db.select().from(t).where(eq(t.userId, n.userId))
        // Song song: một thiết bị chậm hay hỏng không làm chậm thiết bị khác, cũng không giữ giao dịch của worker lâu.
        const results = await Promise.all(rows.map((row) => toDevice(row, n)))
        out.push(results.includes('ok') ? 'ok' : results.includes('retry') ? 'retry' : 'drop')
      }
      return out
    },
  }
}

type Ctx = { deps: AppDeps; user: { id: string }; orgId: string }

export const pushConfig = (c: Ctx) => ({ publicKey: c.deps.env.vapid?.publicKey ?? null })

export async function pushSubscribe(c: Ctx, i: { endpoint: string; p256dh: string; auth: string; label: string }) {
  if (!c.deps.env.vapid) throw new ORPCError('BAD_REQUEST', { message: 'Máy chủ chưa cấu hình thông báo đẩy.' })
  try { await checkConnectorUrl(i.endpoint, c.deps.env.connectorEgress) } catch {
    throw new ORPCError('BAD_REQUEST', { message: 'Địa chỉ nhận thông báo của trình duyệt không hợp lệ.' })
  }
  const db = c.deps.systemDb
  const hash = hashOf(i.endpoint)
  const key = await orgKeyFor(db, c.deps.env.masterKey, c.orgId)
  const row = {
    orgId: c.orgId, userId: c.user.id, label: i.label, createdAt: new Date(),
    endpointEnc: seal(key, i.endpoint, aadOf(hash)), keysEnc: seal(key, JSON.stringify({ p256dh: i.p256dh, auth: i.auth }), aadOf(hash)),
  }
  // Trình duyệt đã thuộc người khác (đăng nhập tài khoản khác): chuyển sang người này, không gửi cho cả hai.
  await db.insert(t).values({ ...row, endpointHash: hash }).onConflictDoUpdate({ target: t.endpointHash, set: row })
  const extra = await db.select({ id: t.id }).from(t).where(eq(t.userId, c.user.id)).orderBy(desc(t.createdAt)).offset(MAX_DEVICES)
  if (extra.length) await db.delete(t).where(inArray(t.id, extra.map((r) => r.id)))
  return { ok: true as const }
}

export async function pushUnsubscribe(c: Ctx, i: { endpoint: string }) {
  await c.deps.systemDb.delete(t).where(and(eq(t.endpointHash, hashOf(i.endpoint)), eq(t.userId, c.user.id)))
  return { ok: true as const }
}
