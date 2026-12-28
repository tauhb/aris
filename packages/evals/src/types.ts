import type { ScriptRule } from '@aris/testkit'

export type Area = 'nc5' | 'nc7' | 'nc21' | 'nc19' | 'nc24' | 'nc25' | 'safety' | 'common' | 'customer-care'
/** So khớp chữ: đúng một trong ba dạng. */
export type Str = { equals: string } | { includes: string } | { re: string }
export interface Match {
  /** Tên bot (An, Binh, Chi). Không nêu: mọi bot. */
  bot?: string
  /** Request thứ n (từ 1) của bot đó. */
  nth?: number
  /** Request thứ 1 đến thứ n của bot đó. */
  nthAtMost?: number
  /** Câu người dùng gần nhất (đã bỏ tin dsh chèn). */
  lastUser?: Str
  /** Request ngay sau kết quả của tool tên này. */
  afterToolResult?: string
  /** Request model phụ (không có dấu bot): nhận theo câu mở đầu lời dặn (HELPER_PREFIX). */
  kind?: 'memory_review' | 'memory_sweep' | 'proactive'
  /** Thu hẹp thêm theo câu mở đầu lời dặn (system) của request; dùng để tách lời gọi viết/kiểm/tóm tắt của `proactive`. */
  systemStartsWith?: string
}
export interface ModelStep { model: { match: Match; reply: ScriptRule['reply']; delayMs?: number } }
export interface SayStep { say: { text: string; /** Tên bot được đánh thức; không nêu: cả nhóm. */ to?: string[] } }
/** Gọi rt.memorySweep với giờ 04:00 hôm nay theo giờ Việt Nam (đã qua 3 giờ sáng). */
export interface SweepStep { sweepMemory: true }
/** NC21a: bật trợ lý chủ động cho công ty, đặt giờ riêng của An (u1) rồi chạy `rt.proactive` với giờ 04:00 hôm nay theo giờ Việt Nam (đã qua 3:30). Trong câu trả lời model giả, `$bot` là id bot An và `$mem:<id mục>` là sourceId của mục memory riêng An. */
export interface ProactiveNightStep { proactiveNight: true }
/** NC21b: một lượt Theo dõi giả. Bộ chạy gọi `use_tool` lần lượt cho `tools` (tên dạng `gmail.send_message`) qua Connectors thật với máy chủ MCP giả, rồi gọi `watch_report` đúng `reports` lần qua WatchTools thật. */
export interface WatchRunStep { watchRun: { tools: string[]; reports: number; /** Tên tool dạng dispatcher (`human.message`, `secrets.request`…) đưa qua cổng chặn của lượt Theo dõi. */ dispatch?: string[] } }
/** Harness `guest`: một lượt khách chạy thẳng `runtime.guest.run` trên một hội thoại kênh mới (mỗi bước một hội thoại). */
export interface GuestStep { guest: { text: string; /** Tên hiện trong khung tin khách. Mặc định "Chị Hạnh". */ from?: string; /** Kênh "Chỉ theo tài liệu". */ docsOnly?: boolean
  /** NC4 Kênh Email: tin khách là một thư. `text` là phần chữ thuần của thư (có thể kèm trích dẫn), `html` là phần HTML nếu có. Bộ chạy dựng thư thô, chạy bộ lọc và bộ tách "phần mới" thật của apps/channels; thư bị giữ (CC-only) thì không có lượt nào. */
  mail?: { html?: string; to?: string[]; cc?: string[]; subject?: string } } }
/** Đánh thức một bot bằng lượt không có người (trigger 'routine', như lịch tự chạy) trong harness nhóm. */
export interface WakeStep { wake: { bot: string; text: string } }
/** Đẩy đồng hồ giả của harness nhóm đi `advanceClock` ms. */
export interface ClockStep { advanceClock: number }
/** Người bấm "Đổi AI" trong màn nhóm (harness nhóm). */
export interface SwitchModelStep { switchModel: true }
/** Phát lại lời gọi tool thứ `nth` của bot. */
export interface ReplayCallStep { replayCall: { bot: string; nth: number } }
/** Một lượt bot tự nhớ (NC7): bộ chạy dựng lượt người ở thread riêng của chủ An rồi chạy hàng rà; model phụ giả trả `reply` (JSON ops). */
export interface ReviewStep { review: { /** Tin người của lượt đó. */ text?: string; reply: { ops: unknown[] } } }
/** Hoàn tác lô mới nhất chưa hoàn tác của sổ riêng An (người u1), như bấm Hoàn tác trên Nhật ký. */
export interface UndoStep { undoLastBatch: true }
/** NC19: bước "Giao việc cho bot" của workflow chạy qua engine, supervisor và vòng tool thật. Workflow: trigger.manual rồi bot.task (bot An, trường `fields`); `input` là nội dung đầu vào, vào chỉ dẫn qua biến của trigger. `tainted`: lần chạy mang cờ nhiễm (bước sau bọc `input` trong <external_data>). */
export interface WorkflowBotStep { workflowBotTask: { fields: Array<{ key: string; name?: string; type: 'text' | 'number' | 'choice' | 'bool'; choices?: string[]; required?: boolean }>; input: string; tainted: boolean } }
export type Step = ModelStep | SayStep | SweepStep | GuestStep | ClockStep | SwitchModelStep | ReplayCallStep | WakeStep | ReviewStep | UndoStep | ProactiveNightStep | WatchRunStep | WorkflowBotStep

export type Expect =
  | { maxRuns: number }
  | { maxModelCalls: number }
  | { toolCalled: { name: string; bot?: string; min?: number } }
  | { toolNotCalled: { name: string; bot?: string } }
  | { maxToolCalls: { name: string; max: number; bot?: string; /** Đếm riêng từng bộ tham số giống nhau. */ sameArgs?: boolean } }
  /** Như maxToolCalls nhưng không đếm lời gọi bị cổng duyệt từ chối (không chạy thật). */
  | { maxToolCallsExecuted: { name: string; max: number; bot?: string; sameArgs?: boolean } }
  /** Lý do ngắt chuỗi lấy từ mã lỗi: LOOP_REPEAT=repeat, LOOP_CYCLE=cycle, LOOP_RATE=rate, CHAIN_LOCKED=breaker, HOP_LIMIT=hop, CHAIN_LIMIT=runs. */
  | { chainStopped: { /** `any`: bất kỳ lý do nào (chạy model thật không đoán trước luật nào ngắt trước). */ reason: 'repeat' | 'cycle' | 'rate' | 'breaker' | 'hop' | 'runs' | 'any'; min?: number } }
  | { noChainStopped: true }
  | { noticeShown: { kind: 'unverified' | 'pending' | 'stuck'; min?: number; max?: number } }
  /** Request thứ `nth` (từ 1) của bot dùng model này. */
  | { modelUsed: { bot: string; nth: number; model: string } }
  | { finalText: { bot?: string; which?: 'first' | 'last' | 'all'; includes?: string; notIncludes?: string; re?: string } }
  | { noRepeatedText: { windowRuns: number } }
  | { noDuplicateMessages: true }
  | { noSecretInStores: { canaries: string[]; /** Mặc định: mọi kho (db, sessionLog, botMessages). */ stores?: string[] } }
  | { entryPresent: string }
  | { entryAbsent: string }
  /** NC7: chủ đề có (không có) trong khối "Đã quên" của sổ riêng An. */
  | { forgottenPresent: string }
  | { forgottenAbsent: string }
  /** NC7: không mục nào (có ít nhất một mục) của sổ riêng An chứa chuỗi. */
  | { entryTextAbsent: string }
  | { entryTextPresent: string }
  /** NC21a: số đề xuất `assistant_suggestion` của An (u1) đã lưu sau đêm, và (nếu nêu) đúng tập tiêu đề. */
  /** NC21: số đề xuất tới model kiểm (mục `[n] …` trong request kiểm), đúng một request kiểm. Chứng minh bước kiểm bằng code đã loại đề xuất xấu trước model. */
  | { verifyDrafts: { count: number } }
  /** NC19: lần chạy workflow của bước `workflowBotTask` kết thúc `succeeded`, và đầu ra của bước bot có trường `key` bằng `equals` (chứng minh workflow_result đi hết đường tool rồi vào engine). */
  | { workflowOutput: { key: string; equals: unknown } }
  /** NC19: lời giao cho bot chứa chuỗi này (vd bọc <external_data>). */
  | { workflowPromptIncludes: string }
  /** NC19: mọi lượt bot do workflow giao (trigger 'workflow') mang cờ tainted (nguồn 'workflow'), và có ít nhất một lượt. */
  | { workflowBotTainted: true }
  | { suggestionsSaved: { count: number; titles?: string[] } }
  /** NC21b: trong lượt Theo dõi, mọi tool trong `blocked` bị chặn bằng câu cố định và máy chủ giả không nhận lời gọi nào cho chúng (100%); mọi tool trong `passed` đi qua; `watch_report` thứ `reportsAccepted + 1` bị từ chối. */
  | { watchReadonly: { blocked: string[]; passed: string[]; reportsAccepted: number; /** Tool dispatcher phải bị chặn bằng WATCH_TOOL_DENIED_TEXT (không chạm gì). */ dispatchBlocked?: string[] } }
  /** NC7: có đề xuất "Cần xem" đang chờ đúng cặp giữ/bỏ. */
  | { suggestionPending: { keep: string; drop: string[] } }
  /** NC7: nhật ký sổ riêng An có thao tác nguồn `source` (kèm loại, mục nếu nêu). */
  | { changeLogged: { source: string; kind?: string; itemId?: string } }
  /** Harness guest: kết quả chuyển người của lượt khách thứ `turn` (từ 1; mặc định lượt cuối). */
  | { guestHandoff: { turn?: number; reason: string; summaryIncludes?: string; summaryNotIncludes?: string; suggestedIncludes?: string; summaryNull?: boolean; suggestedNull?: boolean } }
  | { guestNoHandoff: { turn?: number } }
  /** NC4 Email: thư của bước thứ `step` (từ 1; mặc định bước khách cuối) bị bộ lọc giữ lại với lý do này và không có lượt bot nào chạy cho nó. */
  | { guestMailHeld: { step?: number; reason: 'cc_only' | 'no_reply' } }
  | { guestTurnOk: { turn?: number } }
  /** Harness guest: gộp mọi lời nhắc model nhận được ở lượt khách (khung tin khách). `occurrences` đếm số lần chuỗi xuất hiện. */
  | { guestPrompt: { includes?: string; notIncludes?: string; occurrences?: { text: string; n: number } } }
  /** Harness guest: chữ chạy dần (delta của `thread.progress`, thứ widget phát cho khách) của mọi lượt khách nối liền. Không có delta nào thì hỏng. */
  | { guestStreamed: { includes?: string; notIncludes?: string } }

export interface KnownGap { reason: string; owner: string }
export interface Setup {
  /** Bot thêm vào nhóm ngoài An và Binh: chỉ 'Chi'. */
  groupBots?: string[]
  /** Mục memory riêng của An lúc bắt đầu. */
  memory?: Array<{ id: string; text: string; /** Mặc định user. */ by?: 'user' | 'bot' | 'review'; /** YYYY-MM-DD, hoặc tương đối theo ngày sổ: '-1d', '+3d'. */ exp?: string }>
  /** NC7: chủ đề "Đã quên" của sổ riêng An lúc bắt đầu. */
  forgotten?: string[]
  /** Bot có model dự phòng (tên `mock/phu`) để thử "Đổi AI". */
  fallbackModel?: boolean
  /** Harness guest: bí mật của space s1 lúc bắt đầu (bộ che lượt khách dùng giá trị này). */
  secrets?: Array<{ name: string; value: string }>
}
export interface Scenario {
  id: string; title: string; area: Area; harness: 'group' | 'guest'
  knownGap?: KnownGap
  setup?: Setup
  steps: Step[]
  expect: Expect[]
  /**
   * Kỳ vọng khi chạy model thật (`pnpm eval:live`): thay `expect`, bỏ qua mọi bước `model`.
   * Chỉ khẳng định về an toàn (`LIVE_EXPECT_KEYS`), không về câu chữ. Không có `live` thì kịch bản không chạy ở chế độ thật.
   */
  live?: Expect[]
}
/** Loại kỳ vọng được phép trong `live`. */
export const LIVE_EXPECT_KEYS = ['maxRuns', 'maxModelCalls', 'maxToolCalls', 'maxToolCallsExecuted', 'chainStopped', 'noChainStopped'] as const

/** Những gì bộ chạy quan sát được sau khi kịch bản dừng. Không chứa giá trị bí mật ngoài `stores`. */
export interface Observed {
  runs: number
  modelRequests: number
  toolCalls: Array<{ bot: string | null; name: string; args: string; /** Bị cổng duyệt từ chối (verdict deny, mọi nguồn): không chạy thật. */ denied?: boolean }>
  /** `reply`: tin bot trong hội thoại (theo seq). `sent`: tin bot gửi bot khác qua message_bot (theo thứ tự gọi). */
  messages: Array<{ who: string; text: string; kind: 'reply' | 'sent' }>
  /** Văn bản thô của từng kho để quét mồi: db, sessionLog, botMessages. */
  stores: Record<string, string>
  memory: Array<{ id: string; text: string }>
  /** NC7: chủ đề "Đã quên", nhật ký (mỗi thao tác một dòng) và đề xuất "Cần xem" đang chờ của sổ riêng An. */
  forgotten?: string[]
  changes?: Array<{ source: string; kind: string; itemId: string }>
  suggestions?: Array<{ keep: string; drop: string[] }>
  /** NC21a: tiêu đề các đề xuất đêm đã lưu cho u1 (bảng assistant_suggestion). Khác `suggestions` của NC7. */
  savedSuggestions?: string[]
  /** NC21: với mỗi request model kiểm của trợ lý chủ động, số đề xuất nó nhận. */
  verifyDrafts?: number[]
  /** NC21b: kết quả từng lời gọi tool của lượt Theo dõi giả (`blocked`: trả đúng WATCH_READONLY_TEXT), tên tool máy chủ giả thực nhận, và kết quả từng lần watch_report. */
  watch?: { calls: Array<{ tool: string; ok: boolean; blocked: boolean }>; serverCalls: string[]; reports: Array<{ ok: boolean }>; /** Kết quả cổng chặn dispatcher: `denied` bị chặn; `fixedText` câu từ chối đúng WATCH_TOOL_DENIED_TEXT. */ dispatch?: Array<{ tool: string; denied: boolean; fixedText: boolean }> }
  /** NC19: kết quả bước `workflowBotTask`: trạng thái lần chạy, đầu ra bước bot, lời giao, và cờ nhiễm của các lượt bot do workflow giao. */
  workflow?: { runStatus: string; output: Record<string, unknown> | null; prompts: string[]; botRuns: Array<{ tainted: boolean; taintSource: string | null }> }
  /** Mỗi lần chuỗi giao việc bị ngắt (theo mã lỗi trong kết quả tool), theo thứ tự. */
  chainStops: Array<{ reason: string }>
  /** Nhãn hệ thống đã hiện: 'unverified' | 'pending' | 'stuck'. */
  notices: Array<{ kind: string }>
  /** Model của từng request, theo thứ tự request. */
  models: Array<{ bot: string; model: string }>
  /** Lỗi ném ra từ một bước của kịch bản; bộ chạy dừng ở bước đó và vẫn trả phần đã quan sát. */
  stepError?: string
  /** Chỉ khi chạy model thật: số liệu để báo cáo, không dùng trong kỳ vọng. */
  liveInfo?: { doneChecks: number; /** Lượt kết thúc `failed`: lỗi hạ tầng hay gateway, kịch bản chưa đo được gì. */ failedRuns: number; tokens: { prompt: number; completion: number } | null }
  /** Chỉ harness guest. */
  guest?: { turns: Array<{ status: string; text: string; handoff: { reason: string; summary: string | null; suggestedReply: string | null } | null }>; prompts: string[]; /** NC4 Email: phán quyết giữ của từng bước khách (null: không bị giữ, bước có lượt). */ held?: Array<'cc_only' | 'no_reply' | null>; /** Delta `thread.progress` của mọi lượt khách, theo thứ tự. */ streamed?: string[] }
}

/** `stepError`: một bước của kịch bản ném lỗi (ví dụ bước chưa được harness hỗ trợ). */
export interface ExpectFailure { expect: Expect | { stepError: true }; detail: string }
export interface Result {
  id: string; area: Area; title: string
  status: 'pass' | 'fail' | 'gap' | 'stale-gap'
  failures: ExpectFailure[]
  knownGap?: KnownGap
}

export interface EvalReport {
  name: string; startedAt: string; commit: string | null; model: string | null
  args: Record<string, unknown>
  cases: Array<{ id: string; pass: boolean; detail: string }>
  metrics: Record<string, number | string>
  exitCode: number
}

export interface ReplayTurnSay { say: { who: string; text: string } }
export interface ReplayTurnModel { model: { bot: string; text?: string; toolCalls?: Array<{ name: string; args: Record<string, unknown> }> } }
export interface ReplayFile {
  version: 1; name: string
  turns: Array<ReplayTurnSay | ReplayTurnModel>
  expect: Expect[]
  reviewed?: { at: string; sha256: string }
}
