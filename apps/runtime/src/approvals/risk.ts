/** Nhãn rủi ro của một lời gọi tool (GĐ 3, mục 3): bảng tĩnh cộng phần xét tham số. Thiếu hay lạ thì coi là rủi ro. */
import { toolRisk, type ToolRisk } from '@aris/contracts'
import { publishDataItems, type ConnectorOp } from './classify.ts'
import { shellFloor, shellNet } from './shell-floor.ts'

const PUBLIC_PAGE_REASON = 'Trang đang có link công khai: ai có link thấy ngay bản mới'

export interface RiskCtx { op?: ConnectorOp | null; /** Bảng có kích hoạt đang bật; undefined là chưa tra được. */ tableTriggers?: boolean; /** update_issue: chỉ đổi trạng thái (không phải Xong) của issue mà chính lượt này đang làm nền. */ ownWorkStatus?: boolean; /** publish_app: trang này đang công khai và chưa ghim bản; undefined là chưa tra được. */ publicPage?: boolean }

const LIGHT_BROWSER = new Set(['scroll', 'back', 'tab', 'type', 'select'])
/** Thao tác Gmail nhẹ (mục 3.8): hoàn tác được, chỉ người của kết nối thấy. Kê tên cụ thể, không khớp tiền tố. */
export const LIGHT_GMAIL = new Set(['create_draft', 'update_draft', 'label_message', 'label_thread', 'unlabel_message', 'unlabel_thread', 'modify_message', 'modify_thread',
  'mark_read', 'mark_unread', 'create_label', 'update_label', 'untrash_message', 'untrash_thread'])
/** Gắn hai nhãn này là chuyển thư vào thùng rác hay thư rác. */
const HEAVY_LABEL = /^\s*(?:trash|spam)\s*$/i

const hasHeavyLabel = (v: unknown, depth = 0): boolean => (typeof v === 'string' ? HEAVY_LABEL.test(v)
  : !!v && typeof v === 'object' && (depth > 4 || Object.values(v).some((x) => hasHeavyLabel(x, depth + 1))))

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null)

/** Nhãn nhẹ hơn nhãn nặng nhất của bảng, khi tham số cho phép; null là giữ nhãn của bảng. */
function lighter(tool: string, args: unknown, ctx: RiskCtx): ToolRisk | null {
  const a = obj(args)
  if (tool === 'browser_act') return a && typeof a.action === 'string' && LIGHT_BROWSER.has(a.action) ? 'normal' : null
  if (tool === 'shell') {
    if (!a || typeof a.command !== 'string' || (a.secrets != null && !(Array.isArray(a.secrets) && !a.secrets.length))) return null
    return !shellNet(a.command).sends && shellFloor(a.command, typeof a.cwd === 'string' ? a.cwd : undefined).kind === 'clean' ? 'normal' : null
  }
  if (tool === 'publish_app') return ctx.publicPage === false && a && (a.data == null || (Array.isArray(a.data) && !a.data.length && !publishDataItems(a.data).length)) ? 'safe' : null
  if (tool === 'update_issue' && ctx.ownWorkStatus && ctx.tableTriggers === false) return 'safe'
  if (tool === 'add_rows' || tool === 'update_row' || tool === 'create_issue' || tool === 'update_issue' || tool === 'claim_issue') return ctx.tableTriggers === false ? 'normal' : null
  if (tool === 'use_tool') {
    const op = ctx.op
    if (!op) return null
    if (op.kind === 'read') return 'read'
    if (op.connectorKind !== 'google_gmail' || op.owner || !op.opName || !LIGHT_GMAIL.has(op.opName)) return null
    if (/^(?:modify|label)_/.test(op.opName) && (!obj(a?.args) || hasHeavyLabel(a!.args))) return null
    return 'normal'
  }
  return null
}

export function riskOf(tool: string, args: unknown, ctx: RiskCtx = {}): { risk: ToolRisk; reason: string } {
  const row = toolRisk(tool)
  if (!row) return { risk: 'risky', reason: 'Công cụ chưa được phân loại rủi ro' }
  const reason = tool === 'publish_app' && ctx.publicPage ? PUBLIC_PAGE_REASON : row.reason
  return { risk: (row.byArgs ? lighter(tool, args, ctx) : null) ?? row.risk, reason }
}
