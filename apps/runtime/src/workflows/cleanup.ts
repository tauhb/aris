// NC19: dọn lịch sử workflow một lần mỗi ngày, cùng mốc giờ và cùng cách đặt lịch với dọn bảng (table-cleanup.ts của NC18).
import { shouldRunDaily } from '../table-cleanup.ts'

const IDLE_WAIT_MS = 5000

export class WorkflowCleanup {
  private last: Date | null = null
  private running: Promise<void> | null = null
  private stopped = false
  constructor(private d: { purge: (now: Date, shouldStop: () => boolean) => Promise<{ runs: number; events: number; routineRuns?: number }>; tz: string; hour: number; warn?: (msg: string) => void }) {}

  /** Gọi mỗi vòng giờ. Không bao giờ ném: lỗi chỉ ghi cảnh báo (không kèm nội dung lỗi) và vòng giờ sau thử lại. */
  tick(now: Date): Promise<void> {
    if (this.stopped || this.running || !shouldRunDaily(this.last, now, this.d.tz, this.d.hour)) return Promise.resolve()
    const p: Promise<void> = this.d.purge(now, () => this.stopped).then((r) => {
      this.last = now // đánh dấu sau khi dọn xong
      if (r.runs || r.events || r.routineRuns) console.log(`[workflow] dọn: ${r.runs} lần chạy, ${r.events} sự kiện, ${r.routineRuns ?? 0} dấu vết lịch`)
    }, (e: Error) => { (this.d.warn ?? console.warn)(`[workflow] dọn lỗi ${e?.name ?? 'Error'}`) }).finally(() => { this.running = null })
    this.running = p
    return p
  }

  /** Chờ lần dọn đang chạy, tối đa 5 giây (đóng tiến trình không treo vì một lô dọn chậm); purge thấy cờ stop và dừng ở lô kế. */
  async idle(): Promise<void> {
    if (!this.running) return
    let timer: NodeJS.Timeout | undefined
    await Promise.race([this.running, new Promise<void>((res) => { timer = setTimeout(res, IDLE_WAIT_MS); timer.unref?.() })])
    clearTimeout(timer)
  }
  stop(): void { this.stopped = true }
}
