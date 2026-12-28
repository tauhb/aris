import { DEFAULT_TIMEZONE, describeTrigger, validateTrigger } from '@aris/db'

export type ToolKind = 'read' | 'write' | 'internal'

/** Thao tác trên kết nối mà use_tool sẽ gọi, do module kết nối tra từ bản lưu: loại đọc/ghi và nhãn cho thẻ duyệt. */
export interface ConnectorOp { /** `<connectorId>:<thao tác>`: khoá của luật "Luôn cho phép", không đổi theo người xem hay thứ tự nguồn. */ key: string; kind: 'read' | 'write'; label: string; account: string; title: string
  /** false: use_tool sẽ không gọi gì (nguồn lạ, chưa nối, cần nối lại, không có thao tác); cửa duyệt cho qua không thẻ, use_tool đăng thẻ Nối hay trả lỗi. */
  callable?: boolean
  /** Kết nối riêng (không dùng chung qua bot): người sở hữu kết nối và tên, chỉ người đó duyệt được thẻ (R14). */
  owner?: string; ownerName?: string
  /** Loại kết nối và tên thao tác, lấy từ bản ghi kết nối (không từ nhãn hay slug): mức "Chỉ việc rủi ro" dùng để nhận danh sách nhẹ. */
  connectorKind?: string; opName?: string; /** Bản nối đã chọn cho lời gọi: khoá quyền routine gắn theo nó. */ connectionId?: string }

const READ = new Set([
  // Kết nối: chỉ đọc bản lưu thao tác của các kết nối.
  'find_tool',
  'read_file', 'list_files', 'search_files', 'browser_snapshot', 'computer_observe', 'recall_memory', 'search_history', 'read_history', 'skill',
  // dsh: chỉ đọc trạng thái của chính phiên.
  'get_goal', 'list_agents',
  // dsh: chỉ đọc web; kết quả làm nhiễm lượt (bridge báo run.taint) nên thao tác ghi sau đó vẫn hỏi.
  'web_fetch', 'web_search',
  // Routine (3D): chỉ đọc routine của chính bot.
  'schedule_list',
  // Bot: liệt kê bot trong space, chỉ đọc.
  'list_bots',
  'read_bot_message',
  // NC2: đọc lại toàn văn kết quả tool dài của chính phiên, chỉ đọc.
  'read_result',
  // Giọng (6B): danh sách giọng của khoá bot dùng được.
  'list_voices',
  // NC6: tìm trong Kho, chỉ đọc; kết quả làm nhiễm lượt.
  'kb_search',
  // NC8b: đọc trang App của chính bot.
  'list_apps', 'read_app',
  // NC16: xem lịch sử phiên bản của chính bot (chỉ tóm tắt, không có nội dung chỉ dẫn).
  'list_bot_versions',
  // NC18: đọc bảng dữ liệu của space; kết quả (nội dung ô do người nhập) làm nhiễm lượt, nên thao tác ghi sau đó vẫn hỏi.
  'list_tables', 'describe_table', 'query_table', 'get_row', 'list_issues', 'get_issue',
  // NC19: bot nộp kết quả cho bước workflow đang giao; chỉ ghi state của bước, không đụng dữ liệu ngoài.
  'workflow_result',
  // NC24: bot đọc quy trình và hướng dẫn dựng; chỉ đọc (tên, mô tả do người khác đặt được bọc <external_data>). Ghi nháp là save_workflow_draft (write, luôn hỏi).
  'list_workflows', 'get_workflow', 'workflow_guide',
  // NC25b: xem lần chạy do chính bot gọi; kết quả bọc <external_data> và làm nhiễm lượt (runtime báo). Chạy là run_workflow (write, cửa riêng).
  'workflow_run_status',
])
const INTERNAL = new Set([
  'remember', 'forget_memory', 'forget_topic', 'open_work_update', 'ask_user', 'message_user', 'request_takeover', 'request_secret',
  // NC8b: thẻ duyệt riêng app-public (người duyệt quyết trên thẻ), không hỏi thêm ở cửa duyệt tool.
  'request_public_app',
  // NC16: đề xuất quay về chỉ đăng thẻ; người duyệt quyết trên thẻ bot-restore, bot không tự quay về.
  'propose_bot_restore',
  // dsh: chỉ đổi trạng thái trong phiên (việc cần làm, mục tiêu, thư mục làm việc), không chạm máy hay dữ liệu ngoài.
  'todo_write', 'create_goal', 'update_goal', 'working_directory',
  // dsh: giao việc và nhắn giữa các agent; mọi tool của agent con vẫn qua cửa duyệt với bot cha.
  'subagent', 'subagent_fork', 'workflow', 'send_message', 'interrupt_agent',
  // Routine (3D): nhắc một lần, bỏ đăng kết quả lượt routine.
  'remind_me', 'routine_skip',
  // NC21b: lượt Theo dõi báo mục cho người dùng; chỉ ghi DB của aris.
  'watch_report',
  // Bot: nhắn bot khác; lượt nhiễm vẫn hỏi nhờ cửa taint.
  'message_bot', 'handoff_to_bot',
  // Im lặng trong nhóm (GĐ 2): chỉ bỏ chữ của lượt này.
  'pass',
  // Chuyển lượt trong phòng nhóm (6E3): chỉ ghi ghi chú để aris tạo lượt phòng cho bot kia (cũng bị hạn chế như lượt này).
  'pass_to_bot',
  // Fleet (4B): xem và xếp bot con vào section; quyền kiểm ở cửa duyệt (Fleet.authorize).
  'list_fleet', 'organize_bot',
  // Biểu đồ (5B): chỉ đăng thẻ vào chat; đọc tệp số liệu thì luật Chặn của read_file vẫn áp (policy.ts).
  'render_plot',
  // Bản nháp (NC23a): chỉ đăng thẻ vào chat, không gửi đi đâu.
  'draft_variants',
  // Skill (5C): bot ghi skill của chủ, có hoàn tác; lượt nhiễm vẫn hỏi (không trong TAINT_FREE).
  'save_skill',
  // Giọng (6B): tạo tệp mp3 trong chat bằng khoá giọng công ty; không gửi ra ngoài thread.
  'create_speech',
])
/** Tool ghi bảng dữ liệu (NC18); phiên chạy thử từ chối hết. */
export const TABLE_WRITE_TOOLS = ['add_rows', 'update_row', 'delete_rows', 'create_table', 'change_table_columns', 'create_issue', 'update_issue', 'claim_issue', 'start_issue_work'] as const
/** Trong số đó: luôn hỏi, không có "Luôn cho phép". Thêm và sửa dòng thì có luật theo bảng. */
export const TABLE_HARD_TOOLS = ['delete_rows', 'create_table', 'change_table_columns'] as const
export const TABLE_HARD_REASON = 'Xoá dòng, tạo bảng và đổi cột bảng luôn cần duyệt'
/** Bot ghi nháp quy trình (NC24): luôn hỏi như create_table, không có "Luôn cho phép"; phiên chạy thử từ chối. */
export const WORKFLOW_SAVE_TOOL = 'save_workflow_draft'
export const WORKFLOW_HARD_TOOLS = [WORKFLOW_SAVE_TOOL] as const
export const WORKFLOW_HARD_REASON = 'Dựng nháp quy trình bằng bot luôn cần duyệt'
/** NC25b: bot gọi workflow. Luôn qua thẻ (không "Luôn cho phép"), trừ khi chủ workflow cho bot tự gọi, lượt sạch và người của lượt đã đồng ý đúng các thao tác ghi. */
export const RUN_WORKFLOW_TOOL = 'run_workflow'
export const RUN_WORKFLOW_REASON = 'Bot gọi quy trình chạy dưới tên bạn: cần bạn duyệt'
export const PUBLISH_DATA_REASON = 'Đăng trang có dữ liệu bảng luôn cần duyệt'
/** Thẻ duyệt của các tool này mô tả lịch, cần múi giờ của chủ bot. */
export const SCHEDULE_TOOLS = new Set(['schedule_create', 'schedule_update'])
/** Tool có tham số là đường dẫn tệp. */
export const PATH_TOOLS = new Set(['read_file', 'list_files', 'search_files', 'write_file', 'edit_file', 'attach_file', 'open_path'])
const SUMMARY_MAX = 2048
const SECRET_KEY = /secret|password|passwd|token|api[_-]?key|authorization|otp/i

/**
 * Tool lạ mặc định là write. use_tool theo loại của thao tác (`op`, tra từ bản lưu; nguồn lạ, chưa nối, tên không có trong bản lưu đều là ghi).
 * `op === null` chỉ khi tên sai cú pháp (không gọi được gì bao giờ) nên tính như đọc; không tra được (`undefined`) thì là ghi.
 */
export function classify(tool: string, op?: ConnectorOp | null): ToolKind {
  if (tool === 'use_tool') return op === null ? 'read' : op?.kind ?? 'write'
  return READ.has(tool) ? 'read' : INTERNAL.has(tool) ? 'internal' : 'write'
}

/** Khoá so luật của use_tool là tên thao tác (`gmail.send_message`): "Luôn cho phép" theo bot và tên thao tác, không theo tham số. */
export function useToolKey(args: unknown, op?: ConnectorOp | null): string {
  return op?.key ?? String((args as { name?: unknown } | null)?.name ?? '')
}

/**
 * Khoá luật "Luôn cho phép" cho thao tác ghi trên kết nối riêng (R14): `<connectorId>:<thao tác>@<người sở hữu>`. Chỉ luật dạng này, do chính người sở hữu đặt,
 * mới cho ghi trên kết nối riêng của họ; luật dạng thường không áp cho kết nối riêng.
 */
export const ownedRuleKey = (key: string, owner: string) => `${key}@${owner}`

/** Người sở hữu của thao tác ghi trên kết nối riêng (không dùng chung qua bot); kết nối dùng chung hay thao tác đọc thì không có. */
export function writeOwner(tool: string, op?: ConnectorOp | null): string | undefined {
  return tool === 'use_tool' && op?.kind === 'write' && op.owner ? op.owner : undefined
}

/** Khoá luật trên thẻ use_tool: dạng gắn người sở hữu khi ghi trên kết nối riêng, còn lại `<connectorId>:<thao tác>`. */
export function cardRuleKey(args: unknown, op?: ConnectorOp | null): string {
  const owner = writeOwner('use_tool', op)
  return owner ? ownedRuleKey(useToolKey(args, op), owner) : useToolKey(args, op)
}

const RECIPIENTS: Record<string, string> = { to: 'tới', recipient: 'tới', recipients: 'tới', cc: 'cc', bcc: 'bcc', attendees: 'khách mời' }
const TITLE_KEYS = new Set(['subject', 'title', 'summary', 'name'])
const BODY_KEYS = new Set(['body', 'text', 'content', 'message', 'description', 'html', 'markdown'])
const short = (s: string, max: number) => (s.length > max ? `${s.slice(0, max)}…` : s)
const flat = (v: unknown) => (typeof v === 'string' ? v : Array.isArray(v) ? v.map((x) => (typeof x === 'string' ? x : (x as { email?: unknown })?.email ?? JSON.stringify(x))).join(', ') : JSON.stringify(mask(v)))

/** Thẻ duyệt use_tool: "Gmail · Gửi thư · từ <tài khoản>", rồi tham số rút gọn: người nhận, tiêu đề, thân cắt 120 ký tự, tham số khác cắt ngắn. */
function summarizeUse(args: Record<string, unknown>, op?: ConnectorOp | null): string {
  const head = op ? [op.label, op.title, ...(op.account ? [`từ ${op.account}`] : [])] : [String(args.name ?? '')]
  const a = args.args && typeof args.args === 'object' && !Array.isArray(args.args) ? args.args as Record<string, unknown> : {}
  const parts = Object.entries(a).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => {
    const key = k.toLowerCase()
    if (SECRET_KEY.test(k)) return `${k}: ***`
    if (RECIPIENTS[key]) return `${RECIPIENTS[key]} ${short(flat(v), 200)}`
    if (TITLE_KEYS.has(key)) return `tiêu đề: ${short(flat(v), 200)}`
    if (BODY_KEYS.has(key)) return `nội dung: ${short(flat(v), 120)}`
    return `${k}: ${short(flat(v), 80)}`
  })
  return clip([...head, ...parts].join(' · '))
}

/** Che giá trị bí mật: khoá có tên bí mật, và text khi secret=true. */
function mask(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(mask)
  if (!v || typeof v !== 'object') return v
  const o = v as Record<string, unknown>
  const hide = o.secret === true
  return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, (hide && k === 'text') || (k !== 'secret' && SECRET_KEY.test(k)) ? '***' : mask(x)]))
}

function clip(s: string): string {
  if (Buffer.byteLength(s) <= SUMMARY_MAX) return s
  let out = s.slice(0, SUMMARY_MAX)
  while (Buffer.byteLength(out) > SUMMARY_MAX - 3) out = out.slice(0, -1)
  return `${out}…`
}

const CELL_MAX = 40
const TYPE_VI: Record<string, string> = { text: 'Chữ', number: 'Số', date: 'Ngày', select: 'Chọn', person: 'Người', file: 'Tệp' }
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const rec = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {})
const strs = (v: unknown): string[] => arr(v).filter((x): x is string => typeof x === 'string')

/** Giá trị một ô để hiện trên thẻ: một dòng, rút gọn 40 ký tự. */
export function cellText(v: unknown): string {
  const t = typeof v === 'string' ? v : Array.isArray(v) ? v.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(', ') : v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v)
  return short(t.replace(/\s*[\r\n]+\s*/g, ' '), CELL_MAX)
}

/** Thẻ sửa dòng: đầu thẻ và mỗi ô một dòng `<cột>: <cũ> → <mới>`; chưa biết giá trị cũ thì `<cột>: → <mới>`. */
export function updateRowSummary(table: string, rowLabel: string, changes: Array<{ column: string; old?: unknown; next: unknown }>): string {
  return clip([`Sửa dòng ${rowLabel} trong bảng ${table}`, ...changes.map((c) => `${cellText(c.column)}: ${c.old === undefined || c.old === null || c.old === '' ? '' : `${cellText(c.old)} `}→ ${cellText(c.next)}`)].join('\n'))
}

/** Tóm tắt các tool ghi bảng (NC18); undefined nếu không phải. Người duyệt đọc được cả nội dung sẽ ghi, tối đa vài dòng. */
function summarizeTable(tool: string, a: Record<string, unknown>): string | undefined {
  const table = String(a.table ?? '')
  // Issue: thẻ có giá trị cũ do gate dựng (tableCard); đây là bản thô khi không tra được.
  const fields = () => Object.entries(a).filter(([k]) => !['table', 'issue_id', 'expected_revision'].includes(k)).map(([k, v]) => `${cellText(k)}: ${cellText(v)}`)
  switch (tool) {
    case 'create_issue': return clip([`Tạo issue${table ? ` trong bảng ${table}` : ''}`, ...fields()].join('\n'))
    case 'update_issue': return clip([`Sửa issue ${String(a.issue_id ?? '')}`, ...fields()].join('\n'))
    case 'claim_issue': return `Nhận issue ${String(a.issue_id ?? '')}`
    case 'start_issue_work': return `Làm nền issue ${String(a.issue_id ?? '')}`
    case 'add_rows': {
      const rows = arr(a.rows)
      const preview = rows.slice(0, 3).map((r) => Object.entries(rec(rec(r).values)).slice(0, 4).map(([k, v]) => `${cellText(k)}: ${cellText(v)}`).join(' · '))
      return clip([`Thêm ${rows.length} dòng vào bảng ${table}`, ...preview].join('\n'))
    }
    case 'update_row': return updateRowSummary(table, String(a.row_id ?? ''), Object.entries(rec(a.values)).map(([column, next]) => ({ column, next })))
    case 'delete_rows': {
      const ids = strs(a.row_ids)
      return clip([`Xoá ${ids.length} dòng khỏi bảng ${table}`, ...ids.slice(0, 5)].join('\n'))
    }
    case 'create_table': return clip([`Tạo bảng "${String(a.name ?? '')}"`, ...arr(a.columns).map((c) => `${cellText(rec(c).name)} · ${columnType(rec(c))}`)].join('\n'))
    case 'change_table_columns': {
      const lines = [`Đổi cột bảng ${table}`,
        ...arr(a.add).map((c) => `Thêm cột ${cellText(rec(c).name)} · ${columnType(rec(c))}`),
        ...arr(a.rename).map((r) => `Đổi tên ${cellText(rec(r).from)} → ${cellText(rec(r).to)}`),
        ...strs(a.remove).map((n) => `Xoá cột ${cellText(n)}`),
        ...arr(a.options).map((o) => {
          const x = rec(o)
          const parts = [strs(x.add).length ? `thêm nhãn ${strs(x.add).map(cellText).join(', ')}` : '', strs(x.remove).length ? `bỏ nhãn ${strs(x.remove).map(cellText).join(', ')}` : ''].filter(Boolean)
          return `${cellText(x.column)}: ${parts.join('; ')}`
        })]
      return clip(lines.join('\n'))
    }
  }
  return undefined
}
const columnType = (c: Record<string, unknown>) => `${TYPE_VI[String(c.type)] ?? String(c.type ?? '')}${c.type === 'date' && c.withTime === true ? ' giờ' : ''}${c.type === 'select' || c.type === 'person' ? (c.multi === true ? ' nhiều' : '') : ''}`

/** Bản tóm tắt tham số để khớp luật và hiện trên thẻ: lệnh, đường dẫn, origin, hoặc JSON rút gọn. */
/** Một dòng khai dữ liệu bảng trên thẻ publish_app: cột hiện, cột dùng để lọc (khách xem suy ra được giá trị của chúng), số dòng. */
export function dataLine(table: string, columns: string[], filterColumns: string[], limit: number): string {
  const f = [...new Set(filterColumns)]
  return `Trang sẽ hiện dữ liệu từ bảng: ${table} (${columns.join(', ')})${f.length ? `, lọc theo: ${f.join(', ')}` : ''}, tối đa ${limit} dòng`
}

const nm = (x: unknown) => String(x).slice(0, 64)
/** Các mục `data` đã đọc thô từ tham số của bot (tối đa 5 mục). */
export function publishDataItems(data: unknown): Array<{ table: string; columns: string[]; filterColumns: string[]; limit: number }> {
  if (!Array.isArray(data)) return []
  return data.slice(0, 5).flatMap((x) => {
    const b = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>
    if (typeof b.table !== 'string') return []
    return [{
      table: nm(b.table), columns: Array.isArray(b.columns) ? b.columns.map(nm) : [],
      filterColumns: Array.isArray(b.filters) ? b.filters.flatMap((f) => (f && typeof f === 'object' && typeof (f as { column?: unknown }).column === 'string' ? [nm((f as { column: string }).column)] : [])) : [],
      limit: typeof b.limit === 'number' ? b.limit : 100,
    }]
  })
}

/** Dòng dữ liệu theo tên bot truyền (chưa tra bảng). Gate thay bằng tên đã tra. */
export function publishDataLines(data: unknown): string[] {
  return publishDataItems(data).map((i) => dataLine(i.table, i.columns, i.filterColumns, i.limit))
}

/** Dòng cảnh báo khi trang đang công khai mà bản mới có dữ liệu bảng. */
export const PUBLIC_DATA_WARNING = 'Trang đang có link công khai: ai có link đều xem được các cột này.'

/** Ký tự điều khiển, bidi, zero-width: không được nằm trong tên đưa lên thẻ hay lưu làm tên. */
const HIDDEN_CHARS = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/
export const hasHiddenChars = (s: string, allowLines = false): boolean => HIDDEN_CHARS.test(allowLines ? s.replace(/[\t\r\n]/g, ' ') : s)
/** Tên lên thẻ: một dòng, gộp khoảng trắng, bỏ ký tự ẩn, rút gọn. */
export const flatName = (v: unknown, max = 60): string => short(String(v ?? '').replace(/\s+/g, ' ').replace(new RegExp(HIDDEN_CHARS.source, 'g'), '').trim(), max)

/** Thẻ thô của save_workflow_draft khi chưa tra được nháp cũ: tạo hay sửa, tên, số bước, danh sách bước. Gate thay bằng bản có so sánh. */
function summarizeWorkflowDraft(a: Record<string, unknown>): string {
  const steps = arr(a.steps)
  const head = `${typeof a.workflow_id === 'string' && a.workflow_id ? 'Sửa' : 'Tạo'} nháp quy trình${a.name === undefined ? '' : ` "${flatName(a.name, 80)}"`}: ${steps.length} bước`
  return clip([head, ...steps.slice(0, 20).map((s) => `${flatName(rec(s).name)} · ${flatName(rec(s).kind, 30)}`)].join('\n'))
}

export function summarize(tool: string, args: unknown, timezone: string = DEFAULT_TIMEZONE, op?: ConnectorOp | null): string {
  const a = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>
  if (tool === 'use_tool') return summarizeUse(a, op)
  if (tool === WORKFLOW_SAVE_TOOL) return summarizeWorkflowDraft(a)
  // Thẻ thô khi chưa tra được quy trình; cửa duyệt thay bằng thẻ đủ (trường, thao tác ghi, người chạy).
  if (tool === RUN_WORKFLOW_TOOL) return `Chạy quy trình "${flatName(a.workflow, 80)}"`
  const table = summarizeTable(tool, a)
  if (table !== undefined) return table
  const names = Array.isArray(a.secrets) && a.secrets.length ? ` · bí mật ${a.secrets.map(String).join(', ')}` : ''
  if (tool === 'shell' && typeof a.command === 'string') return clip(a.command + names)
  if (tool === 'secret_request' && typeof a.url === 'string') {
    let where = a.url
    try { const u = new URL(a.url); where = `${u.origin}${u.pathname}` } catch { /* giữ nguyên */ }
    return clip(`${String(a.method ?? 'GET').toUpperCase()} ${where} · bí mật ${String(a.secret ?? '')}`)
  }
  // Xin bí mật: tên · kiểu · origin đầu, không có giá trị (tool INTERNAL, không luật nào khớp theo tóm tắt này).
  if (tool === 'request_secret' && typeof a.name === 'string') {
    const origin = Array.isArray(a.origins) && typeof a.origins[0] === 'string' ? a.origins[0] : ''
    return clip([a.name, typeof a.kind === 'string' ? a.kind : '', origin].filter(Boolean).join(' · '))
  }
  if (PATH_TOOLS.has(tool) && typeof a.path === 'string') return clip(a.path)
  // NC8b: trang App theo slug (khoá của luật "Luôn cho phép") và tiêu đề; không dán HTML vào thẻ.
  if (tool === 'publish_app' && typeof a.slug === 'string') {
    const head = typeof a.title === 'string' && a.title ? `${a.slug} · ${a.title}` : a.slug
    // Dòng dữ liệu nằm ngoài phần bị cắt để mọi tên cột đều hiện trên thẻ.
    return [clip(head), ...publishDataLines(a.data)].join('\n')
  }
  if (tool === 'browser_navigate' && typeof a.url === 'string') {
    try { const o = new URL(a.url).origin; return o === 'null' ? clip(a.url) : o } catch { return clip(a.url) }
  }
  if (tool === 'launch_app' && typeof a.app === 'string') return clip(a.app)
  // Thẻ duyệt routine hiện mô tả lịch theo múi giờ sẽ dùng và việc sẽ làm để người soát.
  if ((tool === 'schedule_create' || tool === 'schedule_update') && a.trigger !== undefined) {
    let when: string
    try { when = describeTrigger(validateTrigger(a.trigger), timezone) } catch { when = 'lịch không hợp lệ' }
    const what = typeof a.instruction === 'string' ? ` · ${a.instruction}` : ''
    return clip(`${typeof a.name === 'string' ? a.name : String(a.id ?? '')} · ${when}${what}`)
  }
  return clip(JSON.stringify(mask(args ?? {})))
}
