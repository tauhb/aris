// NC19: Gmail của người chạy workflow (bước "Gửi email và chờ trả lời"): chọn kết nối Gmail cá nhân, gửi thư, đọc trả lời.
//
// Tên công cụ và tham số theo schema của máy chủ MCP Google (R29; chưa gọi máy chủ thật, R27):
//   send_message { to: [email], subject, body } -> { id, threadId }
//   get_thread   { threadId }                   -> thư có sender/date/plaintextBody/snippet
// Kết nối có `toolsCache` thì đọc inputSchema để chọn `threadId` hay `thread_id`, `to` là mảng hay chuỗi; không có thì dùng dạng Google ở trên.
// Parser còn chịu dạng khác (thread_id, messageId/message_id, from/body, payload.headers + base64url) vì chưa kiểm được với máy chủ thật.
//
// NC25b Email tới (`search`, `message`): tên công cụ tìm và đọc thư CHƯA biết chắc (chưa gọi máy chủ thật, chờ cửa kiểm tay Task 7).
// Chọn theo `toolsCache` của kết nối (chưa có thì hỏi tools/list, không lưu; bản lưu thiếu công cụ thì làm mới một lần qua refreshToolsCache),
// lấy tên đầu tiên có trong danh sách theo thứ tự ưu tiên (tìm theo thư trước, theo luồng sau: luồng thì mỗi thư phải tự khớp điều kiện):
//   tìm:  SEARCH_TOOLS  = search_messages, list_messages, search_emails, search_threads, list_threads
//   đọc:  MESSAGE_TOOLS = get_message, read_message, get_email
// Tham số theo inputSchema: câu tìm `query` | `q`; số kết quả `maxResults` | `max_results` | `limit` | `pageSize` | `page_size` (không có thì bỏ);
// mã thư `messageId` | `message_id` | `id`. Không có công cụ tìm hay đọc nào: ném ConnectorError('NO_TOOL') (nơi gọi coi là lỗi kết nối).
// Kết quả tìm chịu: mảng, hay {threads|messages|results|items|emails: [...]}; luồng có messages[] thì trải ra từng thư; mục không có ngày thì at là Invalid Date.
// Kết quả đọc chịu: thư phẳng (sender/from, subject, plaintextBody/text/body/snippet, date/internalDate, attachments[]) hay dạng API (payload.headers, parts, filename),
// bọc trong {message} hay {messages: [..]}. Nhãn: `labelIds` hay `labels` (chuỗi hoặc {name|id}); GIẢ ĐỊNH (Task 7 kiểm): máy chủ trả tên nhãn
// người dùng ở một trong hai (API Gmail gốc chỉ trả id kiểu Label_123, khi đó so tên không khớp và thư bị bỏ: hỏng theo hướng an toàn).
// Message-ID, In-Reply-To, References đọc từ header (nhận ra thư mailer hệ thống và trả lời của nó). Thư tự động: luật dùng chung `isAutoMail` (@aris/contracts/mail-auto): mailer-daemon/postmaster, header Auto-Submitted (khác "no"), X-Autoreply, X-Autorespond, Precedence bulk/junk/list/auto_reply,
// cộng hai mở rộng an toàn của NC4: X-Auto-Response-Suppress (All/AutoReply) và Content-Type multipart/report (thư báo lỗi gửi).
import { and, asc, eq, isNull } from 'drizzle-orm'
import { schema, type Db, type Tx } from '@aris/db'
import { isAutoMail, type MailHeaders } from '@aris/contracts/mail-auto'
import { ConnectorError, withConnection, type ConnectorNet } from '../connectors/client.ts'
import { refreshToolsCache } from '../connectors/tools-cache.ts'
import type { WorkflowGmail } from './types.ts'

const MAX_TEXT_BYTES = 32 * 1024
const MAX_FROM_BYTES = 320
/** Đồng hồ máy chủ Gmail lệch đồng hồ ta: thư trong khoảng này trước mốc gửi vẫn tính (luồng do ta tạo nên thư cũ hơn nhiều không thể là trả lời). */
const SKEW_MS = 10 * 60_000

type Json = Record<string, unknown>
const isObj = (v: unknown): v is Json => v !== null && typeof v === 'object' && !Array.isArray(v)
const str = (v: unknown): string => (typeof v === 'string' ? v : '')

/** Cắt theo byte UTF-8 (không cắt đôi ký tự). */
export function cutBytes(s: string, max: number): string {
  if (Buffer.byteLength(s) <= max) return s
  let out = ''
  let n = 0
  for (const ch of s) { const b = Buffer.byteLength(ch); if (n + b > max) break; out += ch; n += b }
  return out
}

/** Máy chủ Gmail trả isError: từ chối rõ ràng, thư chưa đi. Lỗi khác sau khi gọi (mạng, kết quả đọc không ra) là không rõ. */
/** Máy chủ từ chối rõ ràng. `status`: mã HTTP của Gmail nếu máy chủ nối trả về (429 là yêu cầu bị từ chối vì quá tần suất, thư chưa gửi). */
export class GmailRejected extends Error { constructor(message: string, public status?: number) { super(message); this.name = 'GmailRejected' } }

/** `structuredContent` nếu có, không thì JSON trong khối text đầu tiên của kết quả MCP. Không đọc được: ném (thư có thể đã gửi, nơi gọi coi là không rõ). */
function jsonOf(result: unknown): unknown {
  const r = isObj(result) ? result : {}
  if (r.structuredContent !== undefined && r.structuredContent !== null) return r.structuredContent
  const first = Array.isArray(r.content) ? r.content.find((c): c is Json => isObj(c) && typeof c.text === 'string') : undefined
  if (!first) throw new ConnectorError('UNPARSEABLE', 'Gmail trả kết quả rỗng')
  try { return JSON.parse(first.text as string) } catch { throw new ConnectorError('UNPARSEABLE', 'Gmail trả kết quả không đọc được') }
}

export function parseGmailSend(result: unknown): { threadId: string; messageId: string } {
  const j = jsonOf(result)
  const o = isObj(j) ? (isObj(j.message) ? { ...j, ...j.message } : j) : {}
  const threadId = str(o.threadId) || str(o.thread_id)
  const messageId = str(o.messageId) || str(o.message_id) || str(o.id)
  if (!threadId) throw new ConnectorError('UNPARSEABLE', 'Gmail không trả mã luồng của thư vừa gửi')
  return { threadId, messageId }
}

export interface ThreadMessage { id: string; from: string; text: string; at: Date }

/** Header theo tên (chữ thường): payload.headers (API Gmail), hay headers là mảng {name, value} hoặc bảng tên → giá trị. Không có: ''. */
const headerOf = (m: Json, name: string): string => {
  for (const hs of [isObj(m.payload) ? m.payload.headers : undefined, m.headers]) {
    if (Array.isArray(hs)) { const h = hs.find((x): x is Json => isObj(x) && str(x.name).toLowerCase() === name); if (h) return str(h.value) }
    else if (isObj(hs)) { const k = Object.keys(hs).find((x) => x.toLowerCase() === name); if (k !== undefined) return str(hs[k]) }
  }
  return ''
}
const fromOf = (v: unknown): string => {
  if (typeof v === 'string') return v
  if (isObj(v)) { const email = str(v.email) || str(v.address); const name = str(v.name); return name && email ? `${name} <${email}>` : email || name }
  return ''
}
const b64 = (s: string) => Buffer.from(s, 'base64url').toString('utf8')
/** Thân thư dạng API Gmail: phần text/plain đầu tiên (đệ quy qua parts). */
function plainOf(p: unknown): string {
  if (!isObj(p)) return ''
  const data = isObj(p.body) ? str(p.body.data) : ''
  if (data && (!str(p.mimeType) || str(p.mimeType) === 'text/plain')) return b64(data)
  for (const part of Array.isArray(p.parts) ? p.parts : []) { const t = plainOf(part); if (t) return t }
  return ''
}
/** Ưu tiên giờ máy chủ nhận thư (internalDate); header Date là giờ máy người gửi, có thể sai. */
function dateOf(m: Json): Date {
  const ms = Number(str(m.internalDate) || (typeof m.internalDate === 'number' ? m.internalDate : NaN))
  if (Number.isFinite(ms)) return new Date(ms)
  return new Date(str(m.date) || str(m.at) || str(m.sentAt) || headerOf(m, 'date') || NaN)
}

/** Thư của luồng theo thứ tự máy chủ trả. `at` có thể là Invalid Date nếu không có ngày. Không thấy `messages[]`: ném. */
export function parseGmailThread(result: unknown): ThreadMessage[] {
  const j = jsonOf(result)
  const msgs = Array.isArray(j) ? j : isObj(j) ? (Array.isArray(j.messages) ? j.messages : isObj(j.thread) && Array.isArray(j.thread.messages) ? j.thread.messages : null) : null
  if (!msgs) throw new ConnectorError('UNPARSEABLE', 'Gmail trả luồng thư không đọc được')
  return msgs.filter(isObj).map((m) => ({
    id: str(m.id) || str(m.messageId) || str(m.message_id),
    from: cutBytes(fromOf(m.sender ?? m.from) || headerOf(m, 'from'), MAX_FROM_BYTES),
    text: cutBytes(str(m.plaintextBody) || str(m.text) || str(m.body) || str(m.plain) || plainOf(m.payload) || str(m.snippet), MAX_TEXT_BYTES),
    at: dateOf(m),
  }))
}

/** Địa chỉ trong "Tên <a@b>" (hoặc nguyên chuỗi), chữ thường. */
export const addressOf = (from: string): string => (/<([^>]*)>/.exec(from)?.[1] ?? from).trim().toLowerCase()

const validAddress = (a: string) => /^[^@\s<>]+@[^@\s<>]+$/.test(a)

/**
 * Thư trả lời: có `from`, không từ `self`, không phải thư đã gửi (`messageId`), không phải thư báo lỗi tự động (mailer-daemon, postmaster),
 * và không cũ hơn mốc gửi quá {SKEW_MS}. Thư không có ngày thì giữ, `at` lấy mốc gửi. Sắp theo `at` (ổn định).
 * Rủi ro còn mở: thư tự động trả lời (vắng mặt) vẫn tính là trả lời.
 */
export function pickReplies(msgs: ThreadMessage[], p: { after: Date; self: string; messageId?: string }): Array<{ from: string; text: string; at: Date }> {
  const self = addressOf(p.self)
  const floor = p.after.getTime() - SKEW_MS
  return msgs
    .filter((m) => m.from.trim() && !(p.messageId && m.id === p.messageId) && addressOf(m.from) !== self && !isAutoMail({}, addressOf(m.from))
      && (Number.isNaN(m.at.getTime()) || m.at.getTime() >= floor))
    .map((m) => ({ from: m.from, text: m.text, at: Number.isNaN(m.at.getTime()) ? p.after : m.at }))
    .sort((a, b) => a.at.getTime() - b.at.getTime())
}

export interface FoundMail { id: string; threadId: string; at: Date }
export interface ReadMail {
  from: string; subject: string; text: string; at: Date; attachments: string[]; auto: boolean
  /** Nhãn của thư nếu máy chủ trả (tên hay id); undefined: không biết. */ labels?: string[]
  /** Message-ID (header) và các Message-ID mà thư trả lời (In-Reply-To, References). */ rfcId?: string; refs?: string[]
}

const LIST_KEYS = ['threads', 'messages', 'results', 'items', 'emails'] as const
const idOfMsg = (m: Json): string => str(m.id) || str(m.messageId) || str(m.message_id)
const threadOfMsg = (m: Json): string => str(m.threadId) || str(m.thread_id)

/** Kết quả tìm thư thành danh sách {id, threadId, at} (không trùng mã). Không đọc ra danh sách: ném UNPARSEABLE (riêng {} hay {resultSizeEstimate} là rỗng). */
export function parseGmailSearch(result: unknown): FoundMail[] {
  const j = jsonOf(result)
  let list: unknown[] | null = Array.isArray(j) ? j : null
  if (!list && isObj(j)) {
    const key = LIST_KEYS.find((k) => Array.isArray(j[k]))
    if (key) list = j[key] as unknown[]
    else if (Object.keys(j).length === 0 || 'resultSizeEstimate' in j) list = []
  }
  if (!list) throw new ConnectorError('UNPARSEABLE', 'Gmail trả kết quả tìm thư không đọc được')
  const out = new Map<string, FoundMail>()
  for (const item of list.filter(isObj)) {
    const inner = Array.isArray(item.messages) ? item.messages.filter(isObj) : []
    const parts = inner.length ? inner.map((m) => ({ m, thread: threadOfMsg(m) || str(item.id) || threadOfMsg(item) })) : [{ m: item, thread: threadOfMsg(item) }]
    for (const { m, thread } of parts) {
      const id = idOfMsg(m)
      if (id && !out.has(id)) out.set(id, { id, threadId: thread, at: dateOf(m) })
    }
  }
  return [...out.values()]
}

const MAX_SUBJECT_BYTES = 1000
const MAX_ATTACHMENTS = 50
/** Tên tệp đính kèm: attachments[] (filename/name/fileName) và phần có filename trong payload (đệ quy). Không tải tệp. */
function attachmentsOf(m: Json): string[] {
  const names: string[] = []
  for (const a of Array.isArray(m.attachments) ? m.attachments : []) {
    const n = typeof a === 'string' ? a : isObj(a) ? str(a.filename) || str(a.name) || str(a.fileName) : ''
    if (n.trim()) names.push(n.trim())
  }
  const walk = (p: unknown, depth: number) => {
    if (!isObj(p) || depth > 10) return
    if (str(p.filename).trim()) names.push(str(p.filename).trim())
    for (const part of Array.isArray(p.parts) ? p.parts : []) walk(part, depth + 1)
  }
  walk(m.payload, 0)
  return [...new Set(names)].slice(0, MAX_ATTACHMENTS).map((n) => cutBytes(n, 200))
}
/** Các header thư tự động cần xét (khoá chữ thường). */
const AUTO_HEADERS = ['auto-submitted', 'x-autoreply', 'x-autorespond', 'x-auto-response-suppress', 'precedence', 'content-type'] as const
/** Thư tự động: người gửi hệ thống, hay header đánh dấu trả lời tự động/thư hàng loạt (nếu máy chủ trả header). Luật ở contracts. */
function autoOf(m: Json, from: string): boolean {
  const h: MailHeaders = {}
  for (const k of AUTO_HEADERS) h[k] = headerOf(m, k)
  return isAutoMail(h, addressOf(from))
}

/** Một thư đã đọc: người gửi (≤ 320 byte), tiêu đề, chữ (≤ 32 KB, cắt đúng UTF-8), ngày (có thể Invalid Date), tên tệp đính kèm, có phải thư tự động. */
export function parseGmailMessage(result: unknown): ReadMail {
  const j = jsonOf(result)
  const m = isObj(j) ? (isObj(j.message) ? j.message : Array.isArray(j.messages) && isObj(j.messages[0]) ? j.messages[0] : j) : null
  if (!m || !(idOfMsg(m) || m.payload || m.from || m.sender)) throw new ConnectorError('UNPARSEABLE', 'Gmail trả thư không đọc được')
  const from = cutBytes(fromOf(m.sender ?? m.from) || headerOf(m, 'from'), MAX_FROM_BYTES)
  const rfcId = headerOf(m, 'message-id').trim()
  const refs = [...new Set(`${headerOf(m, 'in-reply-to')} ${headerOf(m, 'references')}`.match(/<[^<>\s]{1,300}>/g) ?? [])].slice(0, 50)
  const labels = labelsOf(m)
  return {
    from, subject: cutBytes(str(m.subject) || headerOf(m, 'subject'), MAX_SUBJECT_BYTES),
    text: cutBytes(str(m.plaintextBody) || str(m.text) || str(m.body) || str(m.plain) || plainOf(m.payload) || str(m.snippet), MAX_TEXT_BYTES),
    at: dateOf(m), attachments: attachmentsOf(m), auto: autoOf(m, from),
    ...(labels ? { labels } : {}), ...(rfcId ? { rfcId: rfcId.slice(0, 300) } : {}), ...(refs.length ? { refs } : {}),
  }
}

/** Nhãn của thư (`labelIds`, `labels`: chuỗi hay {name|id}); máy chủ không trả cả hai thì undefined (không biết). */
function labelsOf(m: Json): string[] | undefined {
  const lists = [m.labelIds, m.labels].filter(Array.isArray) as unknown[][]
  if (!lists.length) return undefined
  return [...new Set(lists.flat().map((x) => (typeof x === 'string' ? x : isObj(x) ? str(x.name) || str(x.id) : '')).filter(Boolean))].slice(0, 100)
}

/** Công cụ tìm thư và đọc thư theo thứ tự ưu tiên (xem đầu tệp). */
export const SEARCH_TOOLS = ['search_messages', 'list_messages', 'search_emails', 'search_threads', 'list_threads'] as const
export const MESSAGE_TOOLS = ['get_message', 'read_message', 'get_email'] as const
const QUERY_KEYS = ['query', 'q']
const LIMIT_KEYS = ['maxResults', 'max_results', 'limit', 'pageSize', 'page_size']
const MESSAGE_ID_KEYS = ['messageId', 'message_id', 'id']

const textOf = (result: unknown): string => {
  const c = isObj(result) && Array.isArray(result.content) ? result.content.find((x): x is Json => isObj(x) && typeof x.text === 'string') : undefined
  return c ? (c.text as string).slice(0, 200) : 'không rõ lý do'
}
/** Máy chủ trả isError: nó từ chối rõ ràng (khác lỗi mạng không rõ kết quả). */
function ensureOk(result: unknown): void {
  if (isObj(result) && result.isError === true) {
    const sc = isObj(result.structuredContent) ? result.structuredContent : null
    const status = [sc?.status, sc?.statusCode, isObj(sc?.error) ? sc!.error.code : undefined].find((v): v is number => typeof v === 'number')
    throw new GmailRejected(`Gmail từ chối: ${textOf(result)}`, status)
  }
}

type Use = typeof withConnection
type ToolSchema = { properties?: Record<string, { type?: unknown }> }
type ToolInfo = { name: string; inputSchema?: unknown }
const propsOf = (t: ToolInfo): Record<string, unknown> => (isObj(t.inputSchema) && isObj(t.inputSchema.properties) ? t.inputSchema.properties : {})
const pickKey = (t: ToolInfo, keys: string[], def: string | null): string | null => keys.find((k) => k in propsOf(t)) ?? def

export function createWorkflowGmail(d: { db: Db; master: Buffer; net: ConnectorNet; /** Tiêm để test (client MCP giả). */ use?: Use }): WorkflowGmail {
  const use: Use = d.use ?? withConnection
  /** Làm mới danh sách công cụ: đường sẵn có (refreshToolsCache, lưu bản mới); test tiêm `use` thì hỏi tools/list qua nó, không lưu. */
  const refresh = async (connectionId: string): Promise<ToolInfo[]> => {
    if (!d.use) return (await refreshToolsCache(d.db, d.master, d.net, connectionId)).map((t) => ({ name: t.name, inputSchema: t.inputSchema }))
    const r = await use(d.db, d.master, d.net, connectionId, (cl) => cl.listTools())
    return r.tools.map((t) => ({ name: t.name, inputSchema: t.inputSchema }))
  }
  /** inputSchema của công cụ trong toolsCache của kết nối (không gọi mạng); không có thì undefined. */
  const schemaOf = async (connectionId: string, tool: string): Promise<ToolSchema | undefined> => {
    try {
      const [c] = await d.db.select({ cache: schema.connection.toolsCache }).from(schema.connection).where(eq(schema.connection.id, connectionId))
      const t = c?.cache?.tools?.find((x) => x.name === tool)
      return isObj(t?.inputSchema) ? (t!.inputSchema as ToolSchema) : undefined
    } catch { return undefined }
  }
  /** Công cụ của kết nối: toolsCache, chưa có thì hỏi tools/list một lần (không lưu). */
  const toolsOf = async (connectionId: string): Promise<{ tools: ToolInfo[]; cached: boolean }> => {
    const [c] = await d.db.select({ cache: schema.connection.toolsCache }).from(schema.connection).where(eq(schema.connection.id, connectionId))
    if (c?.cache?.tools) return { tools: c.cache.tools, cached: true }
    const r = await use(d.db, d.master, d.net, connectionId, (cl) => cl.listTools())
    return { tools: r.tools.map((t) => ({ name: t.name, inputSchema: t.inputSchema })), cached: false }
  }
  const pick = (tools: ToolInfo[], names: readonly string[]) => { for (const n of names) { const t = tools.find((x) => x.name === n); if (t) return t } return null }
  /** Công cụ đầu tiên theo thứ tự ưu tiên. Bản lưu (cũ) không có thì làm mới tools/list một lần rồi mới kết luận NO_TOOL. */
  const toolFor = async (connectionId: string, names: readonly string[], what: string): Promise<ToolInfo> => {
    const { tools, cached } = await toolsOf(connectionId)
    const t = pick(tools, names) ?? (cached ? pick(await refresh(connectionId), names) : null)
    if (t) return t
    throw new ConnectorError('NO_TOOL', `Gmail của người bật không có công cụ ${what}`)
  }
  const addresses = (to: string) => to.split(/[,;]/).map((x) => x.trim()).filter(Boolean)
  const usable = (db: Db | Tx, p: { orgId: string; userId: string }) => and(eq(schema.connection.orgId, p.orgId), eq(schema.connection.userId, p.userId), eq(schema.connection.status, 'ok'), eq(schema.connection.shared, false), isNull(schema.connection.disabledAt),
    eq(schema.connector.orgId, p.orgId), eq(schema.connector.kind, 'google_gmail'), isNull(schema.connector.archivedAt))
  return {
    async connectionOf(db: Db | Tx, p) {
      const [c] = await db.select({ connectionId: schema.connection.id, address: schema.connection.accountLabel }).from(schema.connection)
        .innerJoin(schema.connector, eq(schema.connector.id, schema.connection.connectorId))
        .where(usable(db, p)).orderBy(asc(schema.connection.createdAt), asc(schema.connection.id)).limit(1)
      return c ?? null
    },
    async connectionUsable(db: Db | Tx, p) {
      const [c] = await db.select({ id: schema.connection.id }).from(schema.connection)
        .innerJoin(schema.connector, eq(schema.connector.id, schema.connection.connectorId))
        .where(and(usable(db, p), eq(schema.connection.id, p.connectionId))).limit(1)
      return !!c
    },
    async send(p) {
      const sch = await schemaOf(p.connectionId, 'send_message')
      const list = sch?.properties?.to?.type !== 'string' // mặc định dạng Google: mảng
      const to = list ? addresses(p.to) : p.to
      const r = await use(d.db, d.master, d.net, p.connectionId, (c) => c.callTool({ name: 'send_message', arguments: { to, subject: p.subject, body: p.body } }))
      ensureOk(r)
      return parseGmailSend(r)
    },
    async replies(p) {
      const sch = await schemaOf(p.connectionId, 'get_thread')
      const key = sch?.properties && !('threadId' in sch.properties) && 'thread_id' in sch.properties ? 'thread_id' : 'threadId'
      const r = await use(d.db, d.master, d.net, p.connectionId, (c) => c.callTool({ name: 'get_thread', arguments: { [key]: p.threadId } }))
      ensureOk(r)
      const msgs = parseGmailThread(r)
      let self = p.self
      if (!validAddress(addressOf(self))) {
        // Nhãn kết nối không phải email: lấy địa chỉ từ chính thư đã gửi.
        const mine = addressOf(msgs.find((m) => p.messageId && m.id === p.messageId)?.from ?? '')
        if (!validAddress(mine)) throw new ConnectorError('SELF_UNKNOWN', 'Không biết địa chỉ Gmail của người chạy để loại thư của chính họ')
        self = mine
      }
      return pickReplies(msgs, { after: p.after, self, messageId: p.messageId })
    },
    async search(p) {
      const tool = await toolFor(p.connectionId, SEARCH_TOOLS, 'tìm thư')
      const args: Record<string, unknown> = { [pickKey(tool, QUERY_KEYS, 'query')!]: p.query }
      const lim = pickKey(tool, LIMIT_KEYS, null)
      if (lim) args[lim] = p.limit
      const r = await use(d.db, d.master, d.net, p.connectionId, (c) => c.callTool({ name: tool.name, arguments: args }))
      ensureOk(r)
      // Máy chủ có thể trả cả thư cũ hơn mốc (không hiểu after:): chỉ giữ thư từ mốc (không có ngày thì giữ, nơi gọi xét ngày khi đọc thư).
      return parseGmailSearch(r).filter((m) => Number.isNaN(m.at.getTime()) || m.at.getTime() >= p.after.getTime())
    },
    async message(p) {
      const tool = await toolFor(p.connectionId, MESSAGE_TOOLS, 'đọc thư')
      const r = await use(d.db, d.master, d.net, p.connectionId, (c) => c.callTool({ name: tool.name, arguments: { [pickKey(tool, MESSAGE_ID_KEYS, 'messageId')!]: p.id } }))
      try { ensureOk(r) } catch (e) { if (e instanceof GmailRejected && e.status === 404) return null; throw e }
      return parseGmailMessage(r)
    },
  }
}
