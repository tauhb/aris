// apps/runtime/src/kb/librarian/job.ts
// NC6b: việc nền Thủ thư, mỗi 5 phút: chọn tối đa 4 bộ tới lượt (giữ chỗ 30 phút), mỗi bộ theo thứ tự chưng cất → lint → review.
// Lỗi một bộ chỉ ghi log mã lỗi, không chặn bộ khác; luôn nhả giữ chỗ.
import { LIB_LIMITS, type LibrarianRun } from '@aris/contracts'
import { claimLibrarians, finishLibrarian, type ClaimedLibrarian } from '@aris/db'
import { errCode } from '../../skills.ts'
import { distillCollection, type DistillDeps } from './distill.ts'
import { lintCollection, type LintDeps } from './lint.ts'
import { buildReview } from './review.ts'

export interface LibrarianDeps extends DistillDeps { checkLink: LintDeps['checkLink']; log?: (line: string) => void }

export class KbLibrarian {
  private running: Promise<number> | null = null
  constructor(private d: LibrarianDeps) {}

  tick(o: { now?: Date } = {}): Promise<number> {
    if (this.running) return Promise.resolve(0)
    const job = (async () => {
      const now = o.now ?? new Date()
      const due = await claimLibrarians(this.d.db, { now, limit: LIB_LIMITS.perTick })
      for (const c of due) {
        // Huỷ (runtime đang tắt): chỉ nhả chỗ, không đổi mốc nào để lần khởi động sau làm lại.
        if (this.d.signal?.aborted) await this.release(c)
        else await this.one(c, now)
      }
      return due.length
    })()
    this.running = job
    return job.finally(() => { this.running = null })
  }

  async idle(): Promise<void> { await this.running?.catch(() => {}) }

  private async release(c: ClaimedLibrarian): Promise<void> {
    await finishLibrarian(this.d.db, { collectionId: c.collectionId, lockedUntil: c.lockedUntil })
      .catch((e) => this.log(`bộ ${c.collectionId} không nhả được chỗ: ${errCode(e)}`))
  }

  private async one(c: ClaimedLibrarian, now: Date): Promise<void> {
    let run: LibrarianRun | undefined, distilledAt: Date | undefined, lintedAt: Date | undefined, reviewedWeek: string | undefined
    // Bị huỷ giữa ca: lần chạy dở không được ghi là xong (không đặt mốc, bỏ các bước sau), chỉ nhả chỗ.
    // LibrarianRun.stopped không có giá trị cho việc bị huỷ nên không ghi vào lịch sử.
    const cancelled = () => this.d.signal?.aborted === true
    if (c.distill) {
      distilledAt = now
      try { run = await distillCollection(this.d, c, now) } catch (e) {
        this.log(`bộ ${c.collectionId} chưng cất lỗi: ${errCode(e)}`)
        run = { startedAt: now.toISOString(), finishedAt: new Date().toISOString(), pagesCreated: 0, pagesUpdated: 0, proposals: 0, skipped: [], tokensIn: 0, tokensOut: 0, stopped: 'error' }
      }
    }
    if (cancelled()) return this.release(c)
    if (c.lint) {
      // Lint lỗi vẫn đặt linted_at: đêm sau thử lại, không lặp mỗi 5 phút.
      lintedAt = now
      try { await lintCollection(this.d, c, now) } catch (e) { this.log(`bộ ${c.collectionId} lint lỗi: ${errCode(e)}`) }
    }
    if (cancelled()) return this.release(c)
    if (c.review) {
      try { await buildReview(this.d, c, now); reviewedWeek = c.review.thisWeek } catch (e) { this.log(`bộ ${c.collectionId} review lỗi: ${errCode(e)}`) }
    }
    if (cancelled()) return this.release(c)
    await finishLibrarian(this.d.db, { collectionId: c.collectionId, lockedUntil: c.lockedUntil, run, distilledAt, lintedAt, reviewedWeek })
      .catch((e) => this.log(`bộ ${c.collectionId} không ghi được kết quả: ${errCode(e)}`))
  }

  private log(line: string) { (this.d.log ?? ((l: string) => console.error(`[thủ thư] ${l}`)))(line) }
}
