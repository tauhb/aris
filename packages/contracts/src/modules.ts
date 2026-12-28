// Lớp Module (spec 2026-12-07): tính năng nghiệp vụ bật tắt theo công ty và theo bot. Dữ liệu thuần, web/api/channels/runtime cùng đọc.

/** Bốn cổng chặn: giao diện, API, apps/channels, runtime. */
export const MODULE_GATES = ['ui', 'api', 'channels', 'runtime'] as const

export interface ModuleManifest {
  label: string
  description: string
  /** Tên icon trong apps/web/src/components/Icon.tsx. */
  icon: string
  defaultEnabled: boolean
  /** false: chưa nối đủ cổng; không hiện ở Quản trị, API không cho đổi. Bộ giải vẫn đọc dòng DB. */
  available: boolean
  requires: readonly string[]
  uses: readonly string[]
  /** Gán cho bot mặc định: 'all' mọi bot; 'n/a' module không cấp tool cho bot. */
  botDefault: 'all' | 'none' | 'n/a'
  tools: readonly string[]
  calls: readonly string[]
  skills: readonly string[]
  /** Câu trong hộp xác nhận tắt. */
  offNote: string
  scope: 'org'
  gates: typeof MODULE_GATES
}

const G = MODULE_GATES
export const MODULES = {
  tables: { label: 'Bảng dữ liệu', description: 'Bảng có cột kiểu, bot đọc và ghi dòng', icon: 'table', defaultEnabled: true, available: false, requires: [], uses: [], botDefault: 'all',
    tools: ['list_tables', 'describe_table', 'query_table', 'get_row', 'add_rows', 'update_row', 'delete_rows', 'create_table', 'change_table_columns', 'list_issues', 'get_issue', 'create_issue', 'update_issue', 'claim_issue', 'start_issue_work'],
    calls: ['table.list', 'table.describe', 'table.query', 'table.get', 'table.add', 'table.update', 'table.delete', 'table.create', 'table.columns', 'issue.list', 'issue.get', 'issue.create', 'issue.update', 'issue.claim', 'issue.start_work'],
    skills: ['data-tables'], offNote: 'Mục Bảng ẩn đi và bot thôi đọc, ghi bảng. Dữ liệu vẫn giữ, bật lại là thấy đủ.', scope: 'org', gates: G },
  workflows: { label: 'Workflow', description: 'Quy trình kéo thả nối các bước và bot', icon: 'flow', defaultEnabled: true, available: false, requires: [], uses: ['tables', 'customer_care'], botDefault: 'all',
    tools: ['list_workflows', 'get_workflow', 'workflow_guide', 'save_workflow_draft', 'run_workflow', 'workflow_run_status', 'workflow_result'],
    calls: ['wf.list', 'wf.get', 'wf.guide', 'wf.save', 'wf.run', 'wf.status', 'workflow.result'],
    skills: ['workflow'], offNote: 'Workflow thôi chạy theo kích hoạt; lượt đang chờ giữ nguyên. Dữ liệu vẫn giữ.', scope: 'org', gates: G },
  apps: { label: 'Trang App', description: 'Trang nhỏ bot dựng, chia sẻ trong công ty hoặc công khai', icon: 'panel', defaultEnabled: true, available: false, requires: [], uses: ['workflows', 'tables'], botDefault: 'all',
    tools: ['publish_app', 'list_apps', 'read_app', 'request_public_app'],
    calls: ['publish_app', 'app.list', 'app.read', 'app.requestPublic'],
    skills: ['app-pages'], offNote: 'Trang App ẩn đi, trang công khai hiện "tạm ngưng". Dữ liệu vẫn giữ.', scope: 'org', gates: G },
  kb: { label: 'Kho kiến thức', description: 'Tài liệu công ty, bot trả lời có trích nguồn', icon: 'library', defaultEnabled: true, available: false, requires: [], uses: [], botDefault: 'all',
    tools: ['kb_search'], calls: ['kb.search'],
    skills: [], offNote: 'Kho ẩn đi, đồng bộ dừng, bot thôi tra tài liệu. Dữ liệu vẫn giữ.', scope: 'org', gates: G },
  customer_care: { label: 'Chăm sóc khách', description: 'Hộp thư Hội thoại khách và các kênh nhắn tin cho người ngoài', icon: 'inbox', defaultEnabled: true, available: true, requires: [], uses: ['kb'], botDefault: 'n/a',
    tools: [], calls: [], skills: [],
    offNote: 'Các kênh sẽ ngắt kết nối và bot thôi trả lời khách. Hộp thư và dữ liệu vẫn được giữ, bật lại là chạy tiếp. Tin khách gửi trong lúc tắt có thể không nhận được.', scope: 'org', gates: G },
  email_channel: { label: 'Kênh Email', description: 'Bot trả lời thư gửi tới hộp thư hỗ trợ', icon: 'mail', defaultEnabled: true, available: false, requires: ['customer_care'], uses: [], botDefault: 'n/a',
    tools: [], calls: [], skills: [], offNote: 'Hộp thư thôi nhận và gửi thư. Thư cũ vẫn giữ.', scope: 'org', gates: G },
  office: { label: 'Office', description: 'Skill làm Word, Excel, PowerPoint, PDF tiếng Việt', icon: 'file', defaultEnabled: true, available: false, requires: [], uses: [], botDefault: 'all',
    tools: [], calls: [],
    skills: ['office', 'office-docx', 'office-xlsx', 'office-pptx', 'office-export-pdf', 'office-recalculate', 'office-render'],
    offNote: 'Bot thôi thấy các skill Office. Tệp đã làm vẫn giữ.', scope: 'org', gates: G },
} as const satisfies Record<string, ModuleManifest>

/** Dấu runtime gửi kèm bộ module khi space có bảng Issues: bridge mới hiện tool issue. Không phải module (không vào MODULES, Quản trị). */
export const ISSUES_FLAG = 'tables.issues'
export type ModuleKey = keyof typeof MODULES
export const MODULE_KEYS = Object.keys(MODULES) as ModuleKey[]
/** Thứ tự đăng ký nhóm tool module trong bridge. dsh xếp lại theo tên khi gửi đi (Ruling R1). Bridge có bản sao, test khớp ở Task 7. */
export const MODULE_TOOL_ORDER = ['tables', 'workflows', 'apps', 'kb'] as const

/**
 * Trạng thái module của công ty. Không có dòng: theo defaultEnabled. Module cần (requires) module đang tắt thì tắt theo,
 * lặp tới khi ổn định nên chuỗi dài bao nhiêu bậc cũng đúng. Chỉ tính, không ghi dòng (spec Q7).
 * `keys`, `requiresOf` chỉ để test chuỗi giả; mã thật dùng mặc định.
 */
export function resolveModules(rows: Array<{ key: string; enabled: boolean }>, keys: readonly string[] = MODULE_KEYS, requiresOf: (k: string) => readonly string[] = (k) => (MODULES as Record<string, ModuleManifest>)[k]?.requires ?? []): Record<ModuleKey, boolean> {
  const own = new Map(rows.map((r) => [r.key, r.enabled]))
  const out: Record<string, boolean> = {}
  for (const k of keys) out[k] = own.get(k) ?? (MODULES as Record<string, ModuleManifest>)[k]?.defaultEnabled ?? true
  for (let changed = true; changed;) {
    changed = false
    for (const k of keys) if (out[k] && requiresOf(k).some((r) => out[r] === false)) { out[k] = false; changed = true }
  }
  return out as Record<ModuleKey, boolean>
}

/** Bộ module của một bot: công ty bật, và dòng bot_module (nếu có) hoặc botDefault khác 'none'. */
// Đọc qua kiểu rộng: `as const` thu hẹp botDefault thành 'all'|'n/a', so với 'none' sẽ lỗi TS2367.
const M: Record<ModuleKey, ModuleManifest> = MODULES

export function effectiveBotModules(org: Record<ModuleKey, boolean>, rows: Array<{ moduleKey: string; enabled: boolean }>): Set<ModuleKey> {
  const own = new Map(rows.map((r) => [r.moduleKey, r.enabled]))
  const out = new Set<ModuleKey>()
  for (const k of MODULE_KEYS) if (org[k] && (own.get(k) ?? M[k].botDefault !== 'none')) out.add(k)
  return out
}

const byTool = new Map<string, ModuleKey>(MODULE_KEYS.flatMap((k) => MODULES[k].tools.map((t) => [t, k] as const)))
const byCall = new Map<string, ModuleKey>(MODULE_KEYS.flatMap((k) => MODULES[k].calls.map((c) => [c, k] as const)))
export const moduleOfTool = (name: string): ModuleKey | null => byTool.get(name) ?? null
export const moduleOfCall = (call: string): ModuleKey | null => byCall.get(call) ?? null
export const moduleSkills = (): Map<string, ModuleKey> => new Map(MODULE_KEYS.flatMap((k) => MODULES[k].skills.map((s) => [s, k] as const)))
