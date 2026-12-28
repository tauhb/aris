import { eq } from 'drizzle-orm'
import { schema, threadForPerson, type Db } from '@aris/db'
import type { CancelReason } from '../approvals/texts.ts'
import type { Projector } from '../projector.ts'
import type { SessionKey } from '../session-key.ts'

/** Lượt chờ người nối tối đa chừng này. */
export const CONNECT_TIMEOUT_MS = 24 * 60 * 60_000

export type ConnectOutcome = 'connected' | 'timeout' | 'cancelled'
type Done = { state: 'connected' } | { state: 'timeout' } | { state: 'cancelled'; why: CancelReason } | { state: 'declined' } | { state: 'stale' }
interface Waiting {
  runId?: string
  /** Phiên của lượt đang chờ: Dừng hay tin mới ở phiên này bỏ thẻ. */ session: SessionKey
  botId: string; spaceId: string; connectorId: string; personId: string
  /** Kết nối cần nối lại (null: chưa có kết nối): API báo đúng kết nối này đã nối lại thì cũng giải. */ connectionId: string | null
  resolve(d: Done): void
}

/**
 * Thẻ "Nối <nguồn>" khi người của lượt chưa nối hay kết nối cần nối lại: thẻ vào thread riêng của người đó với bot (theo mẫu thẻ xin bí mật),
 * lượt chờ tới khi API báo đã nối (route `connected`), quá giờ, hay bị huỷ. Chỉ người của thẻ (`personId`) nối được; web kiểm khi bấm.
 */
export class ConnectRequests {
  private waiting = new Map<string, Waiting>()
  /** Lời chờ đang mở theo (người, nguồn, lượt): use_tool song song cho cùng nguồn thiếu dùng chung một thẻ. */
  private open = new Map<string, Promise<ConnectOutcome>>()
  constructor(private o: { db: Db; master: Buffer; projector: Pick<Projector, 'postCard' | 'updateCard'>; timeoutMs?: number }) {}

  /** Đăng thẻ vào thread của `personId` (gắn với lượt `runId`), chờ tối đa 24 giờ. `session` là phiên của lượt đang chờ. */
  request(botId: string, runId: string | undefined, session: SessionKey, p: { connectorId: string; personId: string; connectionId?: string | null }): Promise<ConnectOutcome> {
    const key = `${p.personId}|${p.connectorId}|${runId ?? `phiên:${session}`}`
    const got = this.open.get(key)
    if (got) return got
    const out = this.post(botId, runId, session, p).finally(() => { if (this.open.get(key) === out) this.open.delete(key) })
    this.open.set(key, out)
    return out
  }

  private async post(botId: string, runId: string | undefined, session: SessionKey, p: { connectorId: string; personId: string; connectionId?: string | null }): Promise<ConnectOutcome> {
    const [b] = await this.o.db.select({ id: schema.bot.id, spaceId: schema.bot.spaceId, ownerId: schema.bot.ownerId }).from(schema.bot).where(eq(schema.bot.id, botId))
    const [c] = await this.o.db.select({ label: schema.connector.label, kind: schema.connector.kind }).from(schema.connector).where(eq(schema.connector.id, p.connectorId))
    if (!b || !c) return 'cancelled'
    const th = await this.o.db.transaction((tx) => threadForPerson(tx, { botId, userId: p.personId }))
    const id = crypto.randomUUID()
    const card = { kind: 'connect', id, botId, connectorId: p.connectorId, personId: p.personId, label: c.label, connectorKind: c.kind, state: 'waiting', since: new Date().toISOString() }
    const done = new Promise<Done>((resolve) => {
      const timer = setTimeout(() => finish({ state: 'timeout' }), this.o.timeoutMs ?? CONNECT_TIMEOUT_MS)
      const finish = (d: Done) => { clearTimeout(timer); this.waiting.delete(id); resolve(d) }
      this.waiting.set(id, { session, runId, botId, spaceId: b.spaceId, connectorId: p.connectorId, personId: p.personId, connectionId: p.connectionId ?? null, resolve: finish })
    })
    let messageId: string
    // Thẻ đăng thẳng vào thread riêng của người (th.id); tham số đầu là bot của thẻ.
    try { messageId = await this.o.projector.postCard(botId, runId, card, th.id) } catch (e) {
      this.waiting.get(id)?.resolve({ state: 'stale' })
      throw e
    }
    const d = await done
    await this.o.projector.updateCard(messageId, { ...card, state: d.state, ...(d.state === 'cancelled' ? { cancelReason: d.why } : {}), doneAt: new Date().toISOString() }).catch(() => {})
    return d.state === 'connected' || d.state === 'timeout' ? d.state : 'cancelled'
  }

  /** API báo kết nối `connectionId` (của `personId`, nguồn `connectorId`) vừa nối hay nối lại: lượt chờ của người đó cho nguồn đó, hay chờ đúng kết nối đó, chạy tiếp. Trả số thẻ đã giải. */
  connected(personId: string, connectorId: string, connectionId?: string): number {
    let n = 0
    for (const w of [...this.waiting.values()]) {
      if ((w.personId === personId && w.connectorId === connectorId) || (connectionId && w.connectionId === connectionId)) { w.resolve({ state: 'connected' }); n++ }
    }
    return n
  }

  /** Người của thẻ bấm Không nối: thẻ thành `declined`, lượt nhận "chưa nối". Chỉ đúng `personId` của thẻ. */
  decline(cardId: string, userId: string): 'ok' | 'not_found' | 'forbidden' {
    const w = this.waiting.get(cardId)
    if (!w) return 'not_found'
    if (w.personId !== userId) return 'forbidden'
    w.resolve({ state: 'declined' })
    return 'ok'
  }

  hasWaitingOf(botId: string) { return [...this.waiting.values()].some((w) => w.botId === botId) }
  cancelBot(session: SessionKey, why: CancelReason = 'stopped', keep?: ReadonlySet<string>) { for (const w of [...this.waiting.values()]) if (w.session === session && !keep?.has(w.runId!)) w.resolve({ state: 'cancelled', why }) }
  runnerLost(spaceId: string) { for (const w of [...this.waiting.values()]) if (w.spaceId === spaceId) w.resolve({ state: 'stale' }) }
}
