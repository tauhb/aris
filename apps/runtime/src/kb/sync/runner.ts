// NC6c: bộ chạy đồng bộ định kỳ của Kho. Mỗi tick nhận tối đa một đồng bộ (giữ chỗ SKIP LOCKED), so danh sách ở nguồn với nguồn con,
// tải phần mới/đổi, xoá phần đã mất (chỉ khi danh sách đủ), ghi nhật ký và báo người tạo khi cần nối lại hay lỗi liền.
import {
  claimSync, finishSyncRun, KB_SYNC_LIMITS, notify, putSyncedFile, readSyncToken, removeSyncedSource, resolveNotifications, syncChildren, touchSyncedMeta,
  type ClaimedSync, type Db, type KbSyncRunItem, type KbSyncStats, type KbSyncStatus, type SyncChild,
} from '@aris/db'
import { SyncError, type Lister } from './types.ts'

export interface KbSyncDeps {
  db: Db; master: Buffer
  listerFor(s: ClaimedSync, token: string | null, o?: { deadline?: Date }): Promise<Lister>
  now?: () => Date; signal?: AbortSignal
  /** Chỉ test đặt: hạn mức tải mỗi lần chạy (byte), mặc định KB_SYNC_LIMITS.runBytes. */
  runBytes?: number
}

/** Dừng tải mục mới khi đã chạy tới mốc này (giữ chỗ không được gia hạn, chừa 3 phút để kết thúc). */
const BUDGET_MS = KB_SYNC_LIMITS.leaseMs - 3 * 60_000
/** Website: dò trang xong rồi mới ghi, nên dừng dò sớm hơn 2 phút để còn thời gian ghi các trang đã có trong bộ nhớ. */
const WEB_LIST_MS = BUDGET_MS - 2 * 60_000
const GENERIC = 'Lỗi khi đồng bộ, sẽ thử lại theo lịch.'
const BYTES_NOTE = 'Hết hạn mức 200 MB của lần chạy, phần còn lại lấy ở lần sau'
const TIME_NOTE = 'Hết giờ, lần sau làm tiếp.'
const REAUTH_DRIVE = 'Cần nối lại Google Drive'

export class KbSync {
  private running: Promise<unknown> | null = null
  constructor(private d: KbSyncDeps) {}

  private now = () => this.d.now?.() ?? new Date()

  async tick(): Promise<boolean> {
    if (this.running) return false
    const job = this.once()
    this.running = job
    try { return await job } finally { this.running = null }
  }

  async idle(): Promise<void> { await Promise.allSettled([this.running]) }

  private async once(): Promise<boolean> {
    const { db } = this.d
    const s = await claimSync(db, { leaseMs: KB_SYNC_LIMITS.leaseMs, now: this.now() })
    if (!s) return false
    try { await this.run(s) } catch (err) {
      // Đang tắt hay mất giữ chỗ: không ghi gì, để giữ chỗ tự hết hạn.
      if (this.d.signal?.aborted) return true
      console.warn(`[kho] đồng bộ ${s.id} lỗi: ${(err as Error).name}`)
      await this.finish(s, 'error', emptyStats(), GENERIC, []).catch(() => {})
    }
    return true
  }

  private async finish(s: ClaimedSync, status: KbSyncStatus, stats: KbSyncStats, error: string | null, items: KbSyncRunItem[]) {
    const now = this.now()
    const res = await finishSyncRun(this.d.db, s, { status, stats, error, items, now })
    // Đợt mới: lần chạy tốt thì đóng thông báo cũ, lần cần nối lại / lỗi liền sau sẽ báo lại. 'partial' giữ nguyên.
    if (status === 'ok' && res.ok) await resolveNotifications(this.d.db, { orgId: s.orgId, dedupeKeyPrefix: `kb-sync:${s.id}:`, now }).catch(() => console.warn('[kho] không đóng được thông báo đồng bộ'))
    if (res.notify) {
      await notify(this.d.db, {
        orgId: s.orgId, userIds: [s.createdBy], type: 'kb.sync_failed',
        title: res.notify === 'reauth' ? 'Đồng bộ cần nối lại' : 'Đồng bộ lỗi 3 lần liền',
        body: `${s.title}: ${error ?? GENERIC}`,
        link: s.scope === 'space' ? `/app/knowledge/${s.collectionId}` : `/admin/knowledge/${s.collectionId}`,
        dedupeKey: `kb-sync:${s.id}:${res.notify}`, now,
      }).catch(() => console.warn('[kho] không ghi được thông báo đồng bộ'))
    }
  }

  private async run(s: ClaimedSync): Promise<void> {
    const { db, master, signal } = this.d
    const stop = () => signal?.aborted === true
    if (s.kind === 'drive' && s.connectionId === null) { await this.finish(s, 'needs_reauth', emptyStats(), REAUTH_DRIVE, []); return }
    let lister: Lister, listing
    try {
      const token = s.kind === 'github' ? await readSyncToken(db, master, s) : null
      lister = await this.d.listerFor(s, token, s.kind === 'website' ? { deadline: new Date(s.startedAt.getTime() + WEB_LIST_MS) } : undefined)
      listing = await lister.list(signal)
    } catch (err) {
      if (stop()) return
      if (err instanceof SyncError) await this.finish(s, err.kind === 'auth' ? 'needs_reauth' : 'error', emptyStats(), err.message, [])
      else { console.warn(`[kho] liệt kê ${s.id} lỗi: ${(err as Error).name}`); await this.finish(s, 'error', emptyStats(), GENERIC, []) }
      return
    }

    const byId = new Map<string, SyncChild>((await syncChildren(db, s.id)).map((c) => [c.externalId, c]))
    const stats = emptyStats()
    const items: KbSyncRunItem[] = []
    let budget = this.d.runBytes ?? KB_SYNC_LIMITS.runBytes
    let partial = false, authFailed = false
    let note: string | null = null, authMsg: string | null = null, firstFail: string | null = null

    for (const item of listing.items) {
      if (stop()) return
      const child = byId.get(item.externalId)
      if (child && child.externalVersion === item.version) {
        stats.unchanged++
        if (child.title !== item.title || child.externalPath !== item.path || child.externalUrl !== item.url) {
          if (!(await touchSyncedMeta(db, s, child.id, { title: item.title, externalPath: item.path, externalUrl: item.url }))) return
        }
        continue
      }
      if (budget <= 0) { partial = true; note = BYTES_NOTE; break }
      // Website: nội dung trang đã nằm trong bộ nhớ, không bỏ vì quá giờ (lister đã tự dừng dò sớm hơn).
      if (s.kind !== 'website' && this.now().getTime() - s.startedAt.getTime() >= BUDGET_MS) { partial = true; note = TIME_NOTE; break }
      try {
        const dl = await lister.download(item, signal)
        budget -= dl.data.length
        const r = await putSyncedFile(db, master, s, {
          externalId: item.externalId, externalVersion: item.version, externalUrl: item.url, externalPath: item.path,
          title: item.title, mime: dl.mime || item.mime, data: dl.data,
        }, child?.id ?? null)
        if (r === 'lost') return
        if (r === 'added') stats.added++; else stats.updated++
        items.push({ title: item.path, change: r })
      } catch (err) {
        if (stop()) return
        if (err instanceof SyncError && err.kind === 'auth') { authFailed = true; authMsg = err.message; break }
        stats.failed++
        const reason = err instanceof SyncError ? err.message : GENERIC
        firstFail ??= reason
        items.push({ title: item.path, change: 'failed', reason })
        if (!(err instanceof SyncError)) console.warn(`[kho] tải ${s.id} lỗi: ${(err as Error).name}`)
      }
    }

    // Xoá: chỉ khi danh sách đủ và lần chạy trọn vẹn. Mục lỗi ở danh sách (vd quá lớn) không bao giờ bị xoá.
    const safe = listing.complete && !partial && !authFailed
    const keep = new Set<string>([...listing.items.map((i) => i.externalId), ...listing.failed.flatMap((f) => (f.externalId ? [f.externalId] : []))])
    const gone = new Set(listing.gone ?? [])
    for (const c of byId.values()) {
      if (!(safe ? !keep.has(c.externalId) : gone.has(c.externalId) && !authFailed)) continue
      if (stop()) return
      if (!(await removeSyncedSource(db, s, c.id))) return
      stats.removed++
      items.push({ title: c.externalPath ?? c.title, change: 'removed' })
    }

    // Mọi lần tải đều hỏng (chưa thêm/sửa được gì) thì là lỗi, để chuỗi lỗi liền còn đếm được; lỗi ở danh sách không tính.
    const allDownloadsFailed = stats.failed > 0 && stats.added + stats.updated === 0

    for (const f of listing.failed) { stats.failed++; items.push({ title: f.title, change: 'failed', reason: f.reason }) }

    const status: KbSyncStatus = authFailed ? 'needs_reauth' : allDownloadsFailed ? 'error' : !listing.complete || partial || stats.failed > 0 ? 'partial' : 'ok'
    const joined = [listing.note, note].filter(Boolean).join(' · ') || null
    const error = authFailed ? (authMsg || (s.kind === 'drive' ? REAUTH_DRIVE : 'Cần nối lại nguồn')) : allDownloadsFailed ? (firstFail ?? GENERIC) : joined
    if (stop()) return
    await this.finish(s, status, stats, error ?? null, items)
  }
}

const emptyStats = (): KbSyncStats => ({ added: 0, updated: 0, removed: 0, unchanged: 0, failed: 0 })
