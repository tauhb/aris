// NC19: hợp đồng giữa bộ chạy workflow và từng loại bước.
import type { ChildSpec, Db, RunRow, StepRunRow, Tx, WorkflowRow, notifyIn } from '@aris/db'
import type { Graph, Step, StepErrorCode, StepKind, WaitReason } from '@aris/contracts/workflows'
import type { InvokeDeps } from '../connectors/invoke.ts'
import type { askModel } from '../memory-review/review.ts'
import type { helperFor } from '../helper-model.ts'
import type { RunEnd } from '../projector.ts'
import type { PromptInput } from '../supervisor.ts'

export type WakeEvent =
  | { kind: 'due' } | { kind: 'bot_done'; status: RunEnd; error?: string }
  | { kind: 'approval'; choice: string; proposal: string; by: string } | { kind: 'link'; data: Record<string, unknown> }
  | { kind: 'skip' }   // "Bỏ qua chờ" trong lần chạy thử
  | { kind: 'approvers_gone' }   // thẻ duyệt còn mở mà hết người duyệt (người rời space)
  | { kind: 'child_done' }   // NC25: một lần chạy con của bước vừa kết thúc (hoặc bộ quét thấy bước đợi con không còn con sống)

export type StepResult =
  /** `port` null: bước không có cổng (Trả kết quả kết thúc lần chạy). */
  | { port: string | null; output: unknown }
  | { wait: { reason: WaitReason; dueAt: Date | null; state?: unknown; botRunId?: string } }
  /**
   * `retryable`: chỉ đặt khi CHẮC CHẮN chưa làm gì ngoài đời (engine thử lại sau 30 giây, 2 phút, 10 phút, tối đa 3 lần, chỉ loại bước `canRetry` và lần chạy thật).
   * Không chắc (mất kết nối sau khi đã gửi, quá hạn của bước có tác dụng) thì để trống. Lỗi SQL tạm thời của handler engine tự đánh dấu, handler không cần.
   */
  | { error: { code: StepErrorCode; message: string; output?: unknown; retryable?: boolean } }
  /**
   * Việc ngoài lâu (gọi model, gửi thư, hỏi Gmail). Engine commit bước ('running' khi run; 'waiting' dời hạn 5 phút khi resume),
   * gọi `call` NGOÀI giao dịch và không giữ khoá, rồi khoá lại lần chạy, kiểm lần chạy và bước còn nguyên (bị huỷ thì bỏ kết quả),
   * và áp hàm `call` trả về (trong savepoint, có `tx`) để ra kết quả thật. `call` ném thì bước lỗi OTHER_ERROR. Hàm trả về không được trả `call` nữa.
   * Với `resume` trả `call`: bước vẫn 'waiting' nhưng `dueAt` bị dời +5 phút trong lúc gọi (và wake 'due'/'skip' tới lúc đó bị bỏ qua), nên handler PHẢI đưa
   * sự kiện đang xử lý và hạn gốc vào `state` của nhánh call này (engine ghi cùng lúc dời hạn); nếu không, hàm áp (và lần chờ tiếp) mất hạn gốc.
   * Hạn của `call` là 120 giây: quá hạn thì bước SIDE_EFFECT lỗi INTERRUPTED, bước khác OTHER_ERROR kèm `retryable` (thử lại được nếu loại bước `canRetry`);
   * hàm áp ghi kết quả hỏng ở bước SIDE_EFFECT cũng là INTERRUPTED (việc ngoài đã làm); với `resume` thì bước giữ waiting để bộ quét thử lại (kết quả đến muộn bị bỏ).
   * CẤM: trong `call`, hàm áp hay `afterCommit`, không được `await` wake (`engine.wake`/`advance`) của CHÍNH bước đó: bước đang được giữ trong lúc gọi, chờ nó là tự chờ mình. Cần đánh thức lại thì lên lịch (setTimeout/bộ quét), đừng await.
   * `state` cũng dùng được với `run` trả `call`. Kết quả cũ chỉ được áp khi bước còn đúng 'waiting' với đúng hạn đã dời; có ai park lại thì bị bỏ.
   */
  | { call: (() => Promise<(ctx: StepCtx) => Promise<StepResult> | StepResult>) & { /** Pha chỉ đọc của bước SIDE_EFFECT (vd hỏi Gmail của wait.email): ghi kết quả hỏng không phải INTERRUPTED. */ pure?: boolean }; state?: unknown }

/** Gmail cá nhân của người chạy (Task 12 cài đặt createWorkflowGmail theo interface này). */
export interface WorkflowGmail {
  /** Kết nối Gmail cá nhân đang dùng được của user (status 'ok', chưa disabled, không shared). */
  connectionOf(db: Db | Tx, p: { orgId: string; userId: string }): Promise<{ connectionId: string; address: string } | null>
  /** Kết nối còn dùng được và đúng của user (status 'ok', chưa disabled, không shared, nguồn Gmail chưa lưu trữ). */
  connectionUsable(db: Db | Tx, p: { orgId: string; userId: string; connectionId: string }): Promise<boolean>
  send(p: { connectionId: string; to: string; subject: string; body: string }): Promise<{ threadId: string; messageId: string }>
  /** Thư trong luồng gửi sau `after`, không từ `self`, không phải chính thư đã gửi (`messageId`). */
  replies(p: { connectionId: string; threadId: string; messageId: string; after: Date; self: string }): Promise<Array<{ from: string; text: string; at: Date }>>
  /** NC25b Email tới: thư khớp câu tìm `query` từ `after` (tối đa `limit`). Không có công cụ tìm: ConnectorError NO_TOOL. */
  search(p: { connectionId: string; query: string; after: Date; limit: number }): Promise<Array<{ id: string; threadId: string; at: Date }>>
  /** NC25b Email tới: đọc một thư (chữ ≤ 32 KB); null nếu máy chủ báo không có thư này. */
  message(p: { connectionId: string; id: string }): Promise<{ from: string; subject: string; text: string; at: Date; attachments: string[]; auto: boolean; labels?: string[]; rfcId?: string; refs?: string[] } | null>
}

export interface StepServices {
  supervisor: {
    prompt(p: PromptInput): Promise<void>
    /** Huỷ đúng lượt này (đang chạy: dừng phiên của nó; còn trong hàng: kết thúc 'cancelled' kèm `reason`). */
    cancel?(runId: string, reason?: string): Promise<void>
    /** Đánh hỏng lượt (projector.failRun): lượt kết thúc 'failed' và bước chờ nó được đánh thức bot_done. */
    failRun?(runId: string, message: string): Promise<void>
  }
  askModel: typeof askModel; helperFor: typeof helperFor
  /** Phụ thuộc cho askModel (db, khoá, fetch, signal): handler gọi model ngoài giao dịch nên cần db riêng. */
  modelDeps: Parameters<typeof askModel>[0]
  gmail: WorkflowGmail
  /** Phụ thuộc gọi kết nối (targetFor, opOf, invokeOp) cho bước Gọi kết nối. */
  connectors: InvokeDeps
  notify: typeof notifyIn
  publicUrl: string; linkSecret: Buffer
  mailer: { send(m: { to: string; subject: string; text: string }, o?: { messageId?: string }): Promise<void> }
}

export interface StepCtx {
  tx: Tx; master: Buffer; now: Date; run: RunRow; workflow: WorkflowRow; graph: Graph; step: Step; stepRun: StepRunRow
  config: unknown              // đã giải biến, đã parse theo STEP_CONFIG[kind]
  input: unknown               // đầu vào của lần chạy
  outputs: Map<string, unknown>
  runVars: { resume_link: string; id: string }
  svc: StepServices
  /**
   * Chạy sau commit (gửi prompt cho bot, gửi thư…), theo thứ tự đăng ký. Engine chỉ log khi nó ném: bước đã commit rồi, không hoàn tác.
   * Trách nhiệm của handler: tự bắt lỗi và lên lịch để chuyển nó thành sự kiện 'bot_done'/'due' sau (vd bước chờ có hạn `dueAt`), kẻo bước chờ mãi.
   * Bước lỗi thì afterCommit của nó bị bỏ.
   */
  afterCommit(fn: () => Promise<void>): void
  /** NC25: lần chạy con của đúng bước này (Gọi workflow, Lặp, Song song). */
  children: ChildApi
}

/**
 * NC25: lần chạy con của một bước. Bước đợi con trả `{ wait: { reason: 'children' } }`; mỗi con kết thúc thì bước được đánh thức bằng `child_done`
 * (và bộ quét đánh thức bước đợi con không còn con sống). `state` của bước đợi con phải là object (hoặc để trống): engine giữ phần của nó ở khoá `__kids`.
 */
export interface ChildApi {
  /** Chèn con `queued` trong giao dịch của bước (cùng chỉ số thì trả lại con cũ); sau commit engine xếp hàng. Chặn chuỗi hoặc quá 500 con: bước lỗi LOOP_BLOCKED, không con nào được tạo. */
  spawn(list: ChildSpec[]): Promise<string[]>
  /** Con hiện còn của bước (theo child_index). Con có thể biến mất (workflow con bị xoá): so với `created()`. */
  list(): Promise<RunRow[]>
  /** Số con khác nhau bước đã từng tạo (ghi trong state của bước khi spawn). Lớn hơn `list().length` nghĩa là có con bị xoá: coi là con lỗi. */
  created(): Promise<number>
  /** Đầu ra của con (bước Trả kết quả thành công cuối, không có thì {}). */
  output(run: RunRow): Promise<unknown>
  /**
   * Sau commit: dừng từng con (huỷ cả cây của con). Con còn giữ (`held`, chưa chạy) thì huỷ cả lô một lần, không chạy.
   * `drain` (nhánh Song song): con đang làm dở một bước thì không huỷ ngay; con tự dừng trước bước kế (đọc cờ `stopping` trong state của bước cha).
   */
  stop(ids: string[], o?: { drain?: boolean }): void
  /**
   * Sau commit: nhả con đang giữ (`held`) để hàng đợi của space đưa lên. Lặp lại an toàn (con đã nhả thì thôi). Mất (sập trước khi nhả) thì handler
   * nhả lại ở lần đánh thức sau: bộ quét đánh thức bước mà chỉ còn con giữ.
   */
  release(ids: string[]): void
  /** Sau commit: hồi sinh từng con đã kết thúc (lỗi thì chạy lại, bị dừng thì đi tiếp). Khi còn con chờ hồi sinh, bước không được đánh thức `child_done`. */
  revive(ids: string[]): void
}

export interface StepHandler {
  kind: StepKind
  run(ctx: StepCtx): Promise<StepResult>
  resume?(ctx: StepCtx, ev: WakeEvent): Promise<StepResult>
  /** Huỷ lần chạy khi bước đang chờ: huỷ lượt bot, đóng thẻ duyệt. */
  cancel?(ctx: StepCtx): Promise<void>
}
