// NC19: tin kênh kích hoạt workflow. Trong transaction ingest, tin khớp thì ghi workflow_event (hàng đợi); runtime đọc mỗi 15 giây.
// Đường nóng của mọi tin vào: danh sách workflow nghe kênh được nhớ 30 giây và nạp TRƯỚC giao dịch (preload) để giao dịch không xin thêm kết nối;
// mọi lỗi bị nuốt (savepoint) để không làm hỏng việc nhận tin.
import { eq } from 'drizzle-orm'
import { CATCHUP } from '@aris/contracts/channels'
import { channelListeners, insertWorkflowEvent, matchesChannelTrigger, schema, type ChannelRow, type Db, type Tx } from '@aris/db'

export const matches = matchesChannelTrigger

const TTL_MS = 30_000
/** Chữ trong payload cắt theo byte: cả payload luôn dưới 64 KB. */
const PAYLOAD_TEXT_BYTES = 30_000

/** Cắt theo byte UTF-8, không để dở một ký tự. */
export function cutBytes(s: string, max: number): string {
  if (Buffer.byteLength(s) <= max) return s
  return Buffer.from(s).subarray(0, max).toString('utf8').replace(/�+$/, '')
}

type Listener = Awaited<ReturnType<typeof channelListeners>>[number]
export interface InboundInfo {
  /** Id channel_room của Aris (null: chat riêng hoặc nhóm chưa vào phòng). */
  roomId: string | null; fromGuest: boolean; from: { externalId: string; name: string | null }; text: string; at: Date
  /** Khoá chống trùng bền theo mã tin (xem `sourceKeyOf`); null: kênh không cho mã tin. */
  sourceKey: string | null
}
export interface InboundPlace { ch: ChannelRow; threadId: string; threadKind: 'direct' | 'group' }

/**
 * Khoá chống trùng của một tin. Mã tin ngoài chỉ duy nhất trong một hội thoại (Telegram đánh số riêng mỗi nhóm), nên khoá có hội thoại:
 * tin phòng `room:<roomId>:<mã tin của phòng>` (mọi kênh trong phòng cùng khoá), tin thường `<threadId>:<mã tin ngoài>`. null: không có mã tin.
 */
export const sourceKeyOf = (p: { threadId: string; externalId: string | null | undefined; roomId?: string | null; roomKey?: string | null }): string | null =>
  p.roomId ? (p.roomKey ? `room:${p.roomId}:${p.roomKey}` : null) : p.externalId ? `${p.threadId}:${p.externalId}` : null

export class WorkflowListen {
  private cache = new Map<string, { at: number; rows: Listener[] }>()
  private loading = new Map<string, Promise<void>>()
  private ttl: number
  private clock: () => number
  constructor(private d: { sys: Db; master: Buffer; ttlMs?: number; now?: () => number }) { this.ttl = d.ttlMs ?? TTL_MS; this.clock = d.now ?? Date.now }

  /** Nạp danh sách nghe của các kênh (gọi TRƯỚC khi mở giao dịch ingest). Gộp theo kênh, lỗi chỉ log (dùng bản cũ nếu có). */
  async preload(channelIds: string[]): Promise<void> {
    await Promise.all([...new Set(channelIds)].map((id) => this.load(id)))
  }

  /** Nạp cho kênh nhận tin và mọi kênh trong cùng phòng. */
  async preloadFor(channelId: string, roomId: string | null): Promise<void> {
    const ids = [channelId]
    if (roomId) {
      try { for (const r of await this.d.sys.select({ id: schema.channelThread.channelId }).from(schema.channelThread).where(eq(schema.channelThread.roomId, roomId))) ids.push(r.id) } catch (e) {
        console.error(`[channels] đọc kênh của phòng lỗi: ${(e as Error).name}`)
      }
    }
    await this.preload(ids)
  }

  private load(id: string): Promise<void> {
    const hit = this.cache.get(id)
    if (hit && this.clock() - hit.at < this.ttl) return Promise.resolve()
    const run = this.loading.get(id)
    if (run) return run
    const p = channelListeners(this.d.sys, id).then((rows) => { this.cache.set(id, { at: this.clock(), rows }) })
      .catch((e: Error) => { console.error(`[channels] nạp danh sách workflow nghe kênh ${id} lỗi: ${e.name}`) })
      .finally(() => { this.loading.delete(id) })
    this.loading.set(id, p)
    return p
  }

  /** Chỉ đọc cache (không chạm DB trong giao dịch ingest); chưa nạp thì coi như không có người nghe. */
  private listeners(channelId: string, ch: { orgId: string; spaceId: string }): Listener[] {
    return (this.cache.get(channelId)?.rows ?? []).filter((l) => l.orgId === ch.orgId && l.spaceId === ch.spaceId) // phòng thủ: cùng công ty/space với kênh
  }

  /**
   * Gọi trong transaction của ingest; mọi lỗi bị nuốt và log, không làm hỏng việc nhận tin. Trả id các sự kiện mới ghi
   * (tin trùng khoá chống trùng thì không ghi).
   */
  async onInbound(tx: Tx, p: InboundPlace & InboundInfo): Promise<number[]> {
    return this.onPlaces(tx, [p], p)
  }

  /** Tin mới trong phòng: duyệt listener của mọi kênh trong phòng, mỗi kênh với payload và cuộc trò chuyện của chính nó. */
  async onInboundRoom(tx: Tx, places: InboundPlace[], p: InboundInfo): Promise<number[]> {
    return this.onPlaces(tx, places, p)
  }

  private async onPlaces(tx: Tx, places: InboundPlace[], p: InboundInfo): Promise<number[]> {
    const ids: number[] = []
    for (const pl of places) {
      try {
        for (const l of this.listeners(pl.ch.id, pl.ch)) {
          if (!matches(l.config, { text: p.text, roomId: p.roomId, fromGuest: p.fromGuest, memberDirect: pl.ch.audience === 'member' && pl.threadKind === 'direct' })) continue
          const payload = {
            channel: { id: pl.ch.id, name: pl.ch.name, kind: pl.ch.kind }, conversation: { threadId: pl.threadId, roomId: p.roomId },
            from: { ...p.from, guest: p.fromGuest }, text: cutBytes(p.text, PAYLOAD_TEXT_BYTES), at: p.at.toISOString(),
          }
          // SAVEPOINT: lỗi SQL thật chỉ huỷ phần ghi sự kiện, không làm hỏng cả giao dịch ingest.
          try {
            const id = await tx.transaction((sp) => insertWorkflowEvent(sp, this.d.master, { orgId: l.orgId, spaceId: l.spaceId, workflowId: l.workflowId, payload, sourceKey: p.sourceKey }))
            if (id !== null) ids.push(id); else console.debug(`[channels] sự kiện workflow ${l.workflowId} trùng khoá chống trùng, bỏ (kênh ${pl.ch.id})`)
          } catch (e) {
            console.error(`[channels] ghi sự kiện workflow ${l.workflowId} lỗi (kênh ${pl.ch.id}): ${(e as Error).name}`)
          }
        }
      } catch (e) { console.error(`[channels] kích hoạt workflow lỗi (kênh ${pl.ch.id}): ${(e as Error).name}`) }
    }
    return ids
  }

  /**
   * M3: tin thoại đã có bản chữ (lúc nhận tin chưa có chữ nên chưa kích hoạt). Trả tham số cho `onInbound` để worker ghi CÙNG giao dịch với voiceState 'done',
   * hoặc null nếu không kích hoạt (người bị chặn, nhóm chờ duyệt, tự động, quá CATCHUP.replyMs, lỗi đọc). Gọi TRƯỚC giao dịch (nạp cache).
   */
  async voiceTarget(m: { threadId: string; contactId: string | null; createdAt: Date; externalId: string | null }, ch: ChannelRow, now: Date): Promise<(InboundPlace & InboundInfo) | null> {
    try {
      if (now.getTime() - m.createdAt.getTime() > CATCHUP.replyMs) return null
      const [th] = await this.d.sys.select().from(schema.channelThread).where(eq(schema.channelThread.id, m.threadId))
      const [ct] = m.contactId ? await this.d.sys.select().from(schema.channelContact).where(eq(schema.channelContact.id, m.contactId)) : []
      if (!th || !ct || ct.state === 'blocked' || th.state === 'pending_group' || ct.automated !== null) return null
      await this.preloadFor(ch.id, th.roomId)
      return { ch, threadId: th.id, threadKind: th.kind === 'group' ? 'group' : 'direct', roomId: th.roomId, fromGuest: true, from: { externalId: ct.externalId, name: ct.displayName ?? null }, text: '', at: m.createdAt, sourceKey: sourceKeyOf({ threadId: th.id, externalId: m.externalId }) }
    } catch (e) { console.error(`[channels] kích hoạt workflow từ tin thoại lỗi: ${(e as Error).name}`); return null }
  }
}
