/**
 * Khoá quyền duyệt trước cho routine (GĐ 3 đợt 2): đúng thao tác, đúng đích. Không chắc đích là gì thì trả null
 * (không có nút, lần sau vẫn hỏi).
 */
import { usesSecrets } from './policy.ts'
import { LIGHT_GMAIL } from './risk.ts'
import type { ConnectorOp } from './classify.ts'

export interface PermitTarget { key: string; label: string; recipients?: string[] }

/** Trường chứa đích của một lời gọi kết nối (đã đổi sang snake_case). */
const RECIPIENT = new Set(['to', 'cc', 'bcc', 'recipient', 'recipients', 'channel', 'chat_id', 'thread_id', 'attendees'])
/** Tên trường giống đích gửi mà không nằm trong danh sách: không đoán. */
const LOOKS_LIKE_TARGET = /(^|_)(to|cc|bcc|email|emails|address|recipient|recipients|phone|webhook|url|forward|channel|chat|attendees?)($|_)/
/** Nội dung dựng sẵn hay tệp: đích có thể nằm bên trong. */
const OPAQUE = /(^|_)(raw|mime|attachments?|eml)($|_)/
/** Trường nội dung: chỉ được miễn khi là chuỗi thuần của một thao tác gửi hay tạo. Mọi trường khác ngoài người nhận đi vào khoá. */
const CONTENT = new Set(['subject', 'body', 'text', 'html', 'content', 'message', 'description', 'title', 'summary', 'plain_body', 'html_body', 'markdown_formatted_text'])
/** Danh sách đóng, khớp đúng tên: thao tác ngoài đây thì mọi trường vào khoá (nút vẫn an toàn, chỉ hỏi lại khi đổi). */
const SEND_OPS = new Set(['send_message', 'send_email', 'send_mail', 'create_draft', 'reply_message', 'reply_to_message', 'reply_email', 'post_message', 'chat_post_message', 'slack_post_message', 'slack_send_message', 'gmail_send_message', 'gmail_send_email'])
/** Chuỗi đọc được thành object hay mảng JSON có thể chứa đích. */
const structured = (v: string) => { if (!/^\s*[[{]/.test(v)) return false; try { JSON.parse(v); return true } catch { return false } }
/** Gmail việc nhẹ: chỉ mã thư, mã chuỗi đổi mỗi lần; nhãn đi vào khoá. */
const LIGHT_IDS = new Set(['message_id', 'message_ids', 'thread_id', 'thread_ids'])
/** Đích ngoài người nhận dài quá thì người bấm không đọc hết: không cho nút. */
const EXTRA_MAX = 300
/** JSON ổn định: khoá không đổi theo thứ tự trường. */
const stable = (v: unknown): string => Array.isArray(v) ? `[${v.map(stable).join(',')}]` : obj(v) ? `{${Object.keys(v as object).sort().map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`).join(',')}}` : JSON.stringify(v) ?? 'null'
const HEAVY_LABEL = /^\s*(?:trash|spam)\s*$/i

const snake = (k: string) => k.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[-\s.]+/g, '_').toLowerCase()
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null)

/** Một địa chỉ hay mã đích đã chuẩn hoá; null: không tách chắc chắn được. */
function address(raw: string): string | null {
  const s = raw.trim()
  if (!s) return null
  const angle = /^[^<>,;"]*(?:"[^"<>]*"[^<>,;"]*)?<([^<>\s,;]+)>$/.exec(s)
  if (angle) return angle[1]!.toLowerCase()
  if (/[<>",;]/.test(s) || /\s/.test(s)) return null
  return s.includes('@') ? s.toLowerCase() : s
}

/** Chuỗi hay mảng chuỗi; chuỗi thư nhiều địa chỉ được tách theo dấu phẩy ngoài ngoặc kép. */
function addresses(v: unknown): string[] | null {
  const items = typeof v === 'string' ? v.match(/(?:"[^"]*"|[^,;])+/g) ?? [] : Array.isArray(v) && v.every((x) => typeof x === 'string') ? (v as string[]) : null
  if (!items) return null
  const out = items.map(address)
  return out.some((x) => x === null) ? null : (out as string[])
}

/** Có trường giống đích gửi hay nội dung kín ở cấp lồng, ngoài các trường đích đã đọc. */
function suspicious(v: unknown, depth: number): boolean {
  if (depth > 6) return true
  if (Array.isArray(v)) return v.some((x) => suspicious(x, depth + 1))
  const o = obj(v)
  return !!o && Object.entries(o).some(([k, x]) => RECIPIENT.has(snake(k)) || LOOKS_LIKE_TARGET.test(snake(k)) || OPAQUE.test(snake(k)) || suspicious(x, depth + 1))
}

const heavy = (v: unknown, depth = 0): boolean => (typeof v === 'string' ? HEAVY_LABEL.test(v) : !!v && typeof v === 'object' && (depth > 4 || Object.values(v).some((x) => heavy(x, depth + 1))))

function useTool(args: unknown, op: ConnectorOp): PermitTarget | null {
  if (op.callable === false || !op.connectionId) return null
  const a = obj(args)
  const inner = a?.args === undefined ? {} : obj(a.args)
  if (!inner) return null
  const found: Array<[string, string[]]> = []
  const light = op.connectorKind === 'google_gmail' && !!op.opName && LIGHT_GMAIL.has(op.opName)
  const extra: Array<[string, string]> = []
  const sends = SEND_OPS.has(snake(op.opName ?? ''))
  // `message` chỉ là nội dung khi không còn trường nội dung nào khác; kèm trường khác thì có thể là mã tin.
  const contents = Object.keys(inner).map(snake).filter((n) => CONTENT.has(n)).length
  // Tên trường do bot đặt đi vào chữ trên nút.
  if (Object.keys(inner).some((k) => !/^[\w.-]+$/.test(k))) return null
  if (light && heavy(inner)) return null
  // Hai tên chuẩn hoá về một thì không biết máy chủ đọc tên nào.
  if (new Set(Object.keys(inner).map(snake)).size !== Object.keys(inner).length) return null
  for (const [k, v] of Object.entries(inner)) {
    const name = snake(k)
    if (light && LIGHT_IDS.has(name)) continue
    if (RECIPIENT.has(name)) {
      if (v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length)) continue
      const list = addresses(v)
      if (!list) return null
      found.push([name, [...new Set(list)].sort()])
    } else if (LOOKS_LIKE_TARGET.test(name) || OPAQUE.test(name) || suspicious(v, 1)) return null
    else if (v !== undefined) {
      const content = sends && typeof v === 'string' && !structured(v) && CONTENT.has(name)
        && !(name === 'message' && contents > 1) && !(op.connectorKind === 'openapi' && name === 'body')
      if (!content) extra.push([k, stable(v)])
    }
  }
  extra.sort(([x], [y]) => (x < y ? -1 : 1))
  const shown = extra.map(([k, v]) => `${k}: ${v}`).join(', ')
  if (shown.length > EXTRA_MAX) return null
  // M6: thread_id của Gmail không nói thư tới ai.
  const targets = op.connectorKind === 'google_gmail' ? found.filter(([k]) => k !== 'thread_id') : found
  if (!targets.length) {
    if (!light) return null
  }
  if (new Set(found.map(([k]) => k)).size !== found.length) return null
  found.sort(([x], [y]) => (x < y ? -1 : 1))
  const recipients = [...new Set(found.flatMap(([, l]) => l))]
  return {
    key: JSON.stringify(['use_tool', op.key, op.connectionId, op.owner ?? '', found, extra]),
    label: `${op.label} · ${op.title}${recipients.length ? ` → ${found.map(([k, l]) => `${k}: ${l.join(', ')}`).join('; ')}` : ''}${shown ? ` (${shown})` : ''}`,
    ...(recipients.length ? { recipients } : {}),
  }
}

const TABLE_PERMIT_LABELS = { add_rows: 'Thêm dòng', update_row: 'Sửa dòng', create_issue: 'Tạo issue', update_issue: 'Sửa issue', claim_issue: 'Nhận issue' }

export function permitTarget(p: { tool: string; args: unknown; op?: ConnectorOp | null; tableId?: string; tableName?: string; tableTriggers?: boolean }): PermitTarget | null {
  const a = obj(p.args) ?? {}
  const str = (k: string) => (typeof a[k] === 'string' ? (a[k] as string) : '')
  switch (p.tool) {
    case 'shell': {
      const command = str('command')
      if (!command || usesSecrets(p.tool, p.args) || (a.cwd !== undefined && typeof a.cwd !== 'string')) return null
      return { key: JSON.stringify(['shell', command, str('cwd')]), label: `Chạy đúng lệnh: ${command}${str('cwd') ? ` (tại ${str('cwd')})` : ''}` }
    }
    case 'write_file': case 'edit_file': {
      const path = str('path')
      if (!path.trim() || path.split(/[\\/]/).includes('..')) return null
      return { key: JSON.stringify([p.tool, path]), label: `${p.tool === 'write_file' ? 'Ghi tệp' : 'Sửa tệp'} ${path}` }
    }
    case 'add_rows': case 'update_row': case 'create_issue': case 'update_issue': case 'claim_issue':
      if (!p.tableId) return null
      return { key: JSON.stringify([p.tool, p.tableId, !!p.tableTriggers]), label: `${TABLE_PERMIT_LABELS[p.tool]} trong bảng ${p.tableName ?? p.tableId}` }
    case 'use_tool':
      return p.op ? useTool(p.args, p.op) : null
    case 'web_fetch': case 'browser_navigate': {
      let u: URL
      try { u = new URL(str('url')) } catch { return null }
      if (u.protocol !== 'https:' || u.username || u.password) return null
      return { key: JSON.stringify([p.tool, u.origin]), label: `${p.tool === 'web_fetch' ? 'Đọc trang' : 'Mở trang'} thuộc ${u.origin}` }
    }
    case 'web_search':
      return { key: JSON.stringify(['web_search']), label: 'Tìm kiếm trên web' }
    default:
      return null
  }
}
