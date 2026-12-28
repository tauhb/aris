// GĐ 3 đợt 4: xoá hẳn một cuộc trò chuyện mật (nút Xoá và vòng quét 60 ngày dùng chung). Log chỉ có số lượng và tên lỗi, không có nội dung.
import { and, eq, inArray } from 'drizzle-orm'
import { appendEvent, deleteSealedThread, privateSessionKey, SEALED_TTL_DAYS, sealedExpiresAt, schema, staleSealedThreads, type Db, type SealedDelete } from '@aris/db'
import { removePersonSession, SAFE_ID, sweepPersonSessions } from '../session-dirs.ts'
import { asSession } from '../session-key.ts'
import type { Supervisor } from '../supervisor.ts'

/** Tổng hai hạn chờ giữ dưới ~30 giây: người bấm Xoá đang đợi. */
const TURN_WAIT_MS = 20_000
const CLOSE_WAIT_MS = 10_000
const TTL_MS = SEALED_TTL_DAYS * 86_400_000

export interface SealedPurgeDeps {
  db: Db
  master: Buffer
  supervisor: Pick<Supervisor, 'dropQueue' | 'cancel' | 'whenNoTurn' | 'closeSession' | 'markSearchIndex' | 'forgetSearchIndex'>
  dataDir: string
  turnWaitMs?: number
}

/**
 * Bỏ hàng đợi, dừng lượt, chờ hết lượt, đóng phiên trong runner, rồi mới xoá dòng DB, thư mục phiên và chỉ mục tìm kiếm.
 * Phiên dừng TRƯỚC khi mất dòng thread. 'busy': còn việc chưa dừng được, chưa xoá gì.
 */
export async function purgeSealed(o: SealedPurgeDeps, threadId: string, opts: { staleBefore?: Date } = {}): Promise<SealedDelete> {
  const [th] = await o.db.select().from(schema.thread).where(and(eq(schema.thread.id, threadId), eq(schema.thread.kind, 'sealed')))
  if (!th?.botId || !SAFE_ID.test(th.botId) || !SAFE_ID.test(th.id)) return 'not_found'
  // Xét hạn trước khi dừng lượt: người vừa nhắn lại thì không đụng vào.
  if (opts.staleBefore && (await sealedExpiresAt(o.db, th)).getTime() - TTL_MS >= opts.staleBefore.getTime()) return 'fresh'
  const session = asSession(privateSessionKey(th, { id: th.botId, ownerId: '' }))
  // Chỉ huỷ hộ những lượt chờ đã có từ trước khi dừng: tin tới trong lúc này giữ nguyên để giao dịch xoá trả 'busy'.
  const pending = (await o.db.select({ id: schema.run.id }).from(schema.run).where(and(eq(schema.run.threadId, th.id), inArray(schema.run.status, ['waiting', 'queued'])))).map((r) => r.id)
  o.supervisor.dropQueue(session)
  await o.supervisor.cancel(session, { stop: true })
  // Huỷ trước khi chờ: lượt đang đợi runner khởi động sẽ không được gửi đi nữa.
  if (pending.length) {
    const stale = await o.db.update(schema.run).set({ status: 'cancelled', endedAt: new Date() }).where(and(inArray(schema.run.id, pending), inArray(schema.run.status, ['waiting', 'queued']))).returning({ id: schema.run.id })
    // Xoá trả 'busy' thì cuộc còn đó: tab đang mở phải biết lượt này không chạy nữa.
    for (const s of stale) await o.db.transaction((tx) => appendEvent(tx, o.master, { threadId: th.id, runId: s.id, event: { type: 'run.cancelled', runId: s.id } }))
  }
  if (!(await o.supervisor.whenNoTurn(session, o.turnWaitMs ?? TURN_WAIT_MS))) return 'busy'
  if (!(await o.supervisor.closeSession(session, CLOSE_WAIT_MS))) return 'busy'
  // Đánh dấu chỉ mục trước khi xoá: runtime chết giữa chừng thì lần sau vẫn dọn.
  o.supervisor.markSearchIndex(th.spaceId)
  const result = await o.db.transaction((tx) => deleteSealedThread(tx, th.id, opts))
  if (result !== 'deleted') return result
  // Dòng DB đã mất: bước dọn đĩa lỗi thì vòng quét làm lại, không đổi câu trả lời.
  await removePersonSession(o.dataDir, th.botId, th.id).catch((e) => console.error('[sealed] xoá thư mục phiên:', (e as Error).name))
  await o.supervisor.forgetSearchIndex(th.spaceId, `bot-${session}#${th.segment}`).catch((e) => console.error('[sealed] dọn chỉ mục tìm kiếm:', (e as Error).name))
  return 'deleted'
}

/** Vòng quét (mỗi giờ và lúc khởi động): xoá cuộc quá hạn, rồi thư mục phiên mà thread không còn. Truy vấn DB lỗi thì bỏ cả vòng. */
export async function sweepSealed(o: SealedPurgeDeps, now = new Date()): Promise<{ purged: number; failed: number; orphans: number }> {
  const stale = await o.db.transaction((tx) => staleSealedThreads(tx, now))
  const staleBefore = new Date(now.getTime() - TTL_MS)
  let purged = 0, failed = 0
  for (const s of stale) {
    try { if (await purgeSealed(o, s.threadId, { staleBefore }) === 'deleted') purged++; else failed++ }
    catch (e) { failed++; console.error('[sealed] xoá cuộc quá hạn:', (e as Error).name) }
  }
  const spaces = new Set<string>()
  const orphans = await sweepPersonSessions(o.dataDir,
    async (ids) => (await o.db.select({ id: schema.thread.id }).from(schema.thread).where(inArray(schema.thread.id, ids))).map((r) => r.id),
    (spaceId) => spaces.add(spaceId))
  for (const spaceId of spaces) { o.supervisor.markSearchIndex(spaceId); await o.supervisor.forgetSearchIndex(spaceId).catch((e) => console.error('[sealed] dọn chỉ mục tìm kiếm:', (e as Error).name)) }
  if (purged || failed || orphans) console.log(`[sealed] quét: xoá ${purged} cuộc quá hạn, ${failed} chưa xoá được, ${orphans} thư mục mồ côi`)
  return { purged, failed, orphans }
}
