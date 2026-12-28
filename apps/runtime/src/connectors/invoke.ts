// NC24: lõi gọi kết nối không gắn bot. Dùng chung cho bot (Connectors.use) và bước Gọi kết nối của workflow:
// chọn kết nối theo người và space (targetFor), tra thao tác (opOf), gọi mạng, che bí mật, đọc kết quả (invokeOp).
import { and, eq, isNull } from 'drizzle-orm'
import { permText, toolPerm, type ToolPerm } from '@aris/contracts'
import type { SourceNet } from '@aris/contracts/source-egress'
import { apiSecretOf, orgPolicyOf, pickSpaceConnection, schema, setConnectionStatus, type ApiSpec, type Db, type Tx } from '@aris/db'
import { ruleMatches } from '../approvals/policy.ts'
import { apiSecrets, callApi, scrubSecrets } from './api-call.ts'
import { connectionSecrets, ConnectorError, scrubDeep, withConnection, type ConnectorNet } from './client.ts'
import { kindOf, type ToolKind } from './kinds.ts'
import { refreshToolsCache, usableOpName, type CachedTool } from './tools-cache.ts'

export type Via = { kind: 'mine' } | { kind: 'shared'; connectionId: string }
export interface Target { connectorId: string; connectionId: string | null; kind: string; label: string; shared: boolean; permissions: ToolPerm[] | null; spec: ApiSpec | null; orgId: string
  /** Space và người chạy: luật chặn cấp space và khoá luật gắn người sở hữu. */
  spaceId: string; userId: string }
export interface InvokeDeps { db: Db; master: Buffer; net?: ConnectorNet; sourceNet?: (orgId: string) => Promise<SourceNet>
  /** Workflow: thời gian tối đa (ms, mặc định 60 giây) từ lúc vào lời gọi tới lúc gửi; quá thì beforeSend huỷ. Để test. */ sendBudgetMs?: number }
export type TargetResult = { ok: true; target: Target } | { ok: false; code: 'CONNECTOR_MISSING' | 'CONNECTOR_DENIED'; message: string }
/** phase: 'before' chắc chưa gửi; 'rejected' máy chủ từ chối rõ (isError, 4xx, lỗi giao thức); 'after' không rõ đã chạy hay chưa. */
export type InvokeResult =
  | { ok: true; text: string; data: unknown }
  | { ok: false; phase: 'before' | 'after' | 'rejected'; code: string; message: string; status?: number
    /** Chữ chi tiết đã che bí mật, mang chữ của máy chủ ngoài. Đường bot: đã qua cửa nhiễm. Workflow: chỉ vào đầu ra mã hoá của bước (server_text, cắt 200, lần chạy nhiễm), không bao giờ vào lời lỗi. */
    detail?: string; /** Mã gốc của module kết nối (NEEDS_REAUTH, UNSUPPORTED, NETWORK, TIMEOUT, BAD_PARAMS, DENIED, MCP_ERROR...); HTTP_TEMP: 429/5xx/408 ở initialize hoặc tools/list (chắc chưa gửi); ABORTED/EXPIRED/APPROVAL/CONSENT/CHECK_FAILED: beforeSend dừng. */ cause?: string }
export interface InvokeOpts {
  /** Gọi NGAY trước khi gửi (sau khi có token): trả lý do (cause + message) thì không gửi (phase 'before', hoặc 'after' nếu fn chạy lại sau khi đã gửi một lần). Workflow dùng để kiểm lần chạy, bước, hạn, đồng ý, thẻ duyệt còn nguyên. */ beforeSend?: () => Promise<{ cause: string; message: string } | null>; /** Thao tác ghi không gọi được (lượt Theo dõi): chữ trả lại nằm ở detail. */ writeBlocked?: string; /** Loại lúc duyệt/chọn (bắt buộc): đọc mà nay là ghi thì không gọi. */ expectKind: ToolKind }

const API_KINDS = new Set(['openapi', 'graphql'])
const STALE_MS = 24 * 3_600_000
const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max)}…` : s)
/** Tool nằm trong quyền của kết nối (không giới hạn khi permissions null). */
export const allowedPerm = (t: { permissions: ToolPerm[] | null; kind: string }, tool: { name: string; kind: ToolKind }) => !t.permissions || t.permissions.includes(toolPerm(t.kind, tool))
/** Câu trả khi tool ngoài quyền của kết nối dùng chung của công ty. */
export const connectorDenied = (label: string, op: string, perms: readonly ToolPerm[]) =>
  `[CONNECTOR_DENIED] Kết nối ${label} của công ty chỉ cho ${permText(perms).toLowerCase()}, không cho thao tác ${op}.`

/**
 * Kết nối mà người chạy dùng được cho một nguồn trong space, theo quy tắc của bot (pickSpaceConnection, không gắn bot).
 * `mine`: kết nối riêng của chính người chạy. `shared`: kết nối dùng chung đúng id, còn khớp phạm vi space.
 */
export async function targetFor(db: Db | Tx, p: { orgId: string; spaceId: string; userId: string; connectorId: string; via: Via }): Promise<TargetResult> {
  const r = await pickSpaceConnection(db, p)
  if (!r.ok) return r
  const c = r.cap
  const spec = API_KINDS.has(c.kind) ? (await db.select({ spec: schema.connector.spec }).from(schema.connector).where(eq(schema.connector.id, c.connectorId)))[0]?.spec ?? null : null
  const shared = r.cap.reason === 'assigned'
  return { ok: true, target: { connectorId: c.connectorId, connectionId: c.connectionId, kind: c.kind, label: c.label, shared, permissions: shared ? c.permissions as ToolPerm[] : null, spec, orgId: p.orgId, spaceId: p.spaceId, userId: p.userId } }
}

/** Thao tác của một nguồn: nguồn API lấy từ spec; còn lại bản lưu, chưa có thì nạp, cũ hơn 24 giờ thì làm mới nền. */
export async function loadTools(d: InvokeDeps, t: { connectionId: string | null }, pre?: { tools: CachedTool[] | null; fetchedAt: Date | null }): Promise<CachedTool[] | null> {
  if (!t.connectionId) return null
  const net = d.net ?? DEFAULT_NET
  let tools = pre?.tools, at = pre?.fetchedAt
  if (!pre) {
    const [r] = await d.db.select({ cache: schema.connection.toolsCache, at: schema.connection.toolsFetchedAt }).from(schema.connection).where(eq(schema.connection.id, t.connectionId))
    tools = r?.cache?.tools ? r.cache.tools.filter((x) => usableOpName(x.name)) : null; at = r?.at ?? null
  }
  if (tools) {
    tools = tools.filter((x) => usableOpName(x.name))
    if (!at || Date.now() - at.getTime() > STALE_MS) void refreshToolsCache(d.db, d.master, net, t.connectionId).catch(() => {})
    return tools
  }
  return (await refreshToolsCache(d.db, d.master, net, t.connectionId)).filter((x) => usableOpName(x.name))
}
const DEFAULT_NET: ConnectorNet = { timeoutMs: 60_000, maxBytes: 4 << 20 }

/**
 * Như opOf nhưng chỉ đọc từ spec / bản lưu bằng `db` (giao dịch của bước), không bao giờ gọi mạng.
 * `null`: không có thao tác này trong spec/bản lưu. `'unknown'`: nguồn MCP chưa có bản lưu thao tác (nạp qua mạng bằng opOf ở nơi không giữ giao dịch). Bản lưu cũ vẫn dùng (không làm mới). Chưa kiểm quyền.
 */
export async function opCached(db: Db | Tx, t: Target, op: string): Promise<{ kind: ToolKind; inputSchema: unknown } | null | 'unknown'> {
  if (t.spec) return specOp(t, op)
  if (!t.connectionId) return 'unknown'
  const [r] = await db.select({ cache: schema.connection.toolsCache }).from(schema.connection).where(eq(schema.connection.id, t.connectionId))
  const tools = r?.cache?.tools ? r.cache.tools.filter((x) => usableOpName(x.name)) : null
  if (!tools) return 'unknown'
  const tool = tools.find((x) => x.name === op)
  return tool ? { kind: tool.kind, inputSchema: tool.inputSchema } : null
}
function specOp(t: Target, op: string): { kind: ToolKind; inputSchema: unknown } | null {
  const o = t.spec!.operations.find((x) => x.enabled && x.id === op && usableOpName(x.id))
  return o ? { kind: kindOf(t.kind, o), inputSchema: o.params } : null
}

/** Loại và schema tham số của một thao tác (spec, bản lưu, hoặc nạp qua mạng khi chưa có); null khi nguồn không có thao tác này (hay bị tắt). Chưa kiểm quyền. */
export async function opOf(d: InvokeDeps, t: Target, op: string): Promise<{ kind: ToolKind; inputSchema: unknown } | null> {
  if (t.spec) return specOp(t, op)
  const tool = (await loadTools(d, t))?.find((x) => x.name === op)
  return tool ? { kind: tool.kind, inputSchema: tool.inputSchema } : null
}

/** Luật Chặn cấp space (không gắn bot) cho use_tool: khoá `<connectorId>:<thao tác>`, và dạng gắn người của kết nối riêng. */
export async function blockedByRule(db: Db | Tx, t: Target, op: string): Promise<boolean> {
  const rules = await db.select({ tool: schema.approvalRule.tool, pattern: schema.approvalRule.pattern }).from(schema.approvalRule)
    .where(and(eq(schema.approvalRule.spaceId, t.spaceId), isNull(schema.approvalRule.botId), eq(schema.approvalRule.effect, 'block')))
  const key = `${t.connectorId}:${op}`
  return rules.some((r) => ruleMatches(r, 'use_tool', key) || (!t.shared && ruleMatches(r, 'use_tool', `${key}@${t.userId}`)))
}

/** Văn bản của kết quả tools/call: khối chữ giữ nguyên, khối khác ghi loại; không có khối chữ thì dùng structuredContent. */
export function textOfResult(r: { content?: unknown; structuredContent?: unknown }): string {
  const blocks = Array.isArray(r.content) ? r.content as Array<{ type?: string; text?: unknown; resource?: { text?: unknown; uri?: unknown } }> : []
  const parts = blocks.map((b) => b.type === 'text' && typeof b.text === 'string' ? b.text
    : b.type === 'resource' && typeof b.resource?.text === 'string' ? b.resource.text
      : `[${b.type ?? 'nội dung'}${typeof b.resource?.uri === 'string' ? ` ${b.resource.uri}` : ''}]`)
  if (!parts.some((p) => p && !p.startsWith('[')) && r.structuredContent !== undefined) parts.push(JSON.stringify(r.structuredContent))
  return parts.join('\n')
}

const dataOf = (text: string): unknown => { try { return JSON.parse(text) } catch { return text } }
const fail = (phase: 'before' | 'after' | 'rejected', code: string, message: string, more: { status?: number; detail?: string; cause?: string } = {}): InvokeResult => ({ ok: false, phase, code, message, ...more })

/**
 * Gọi một thao tác. `t` phải vừa lấy từ `targetFor` ngay trước lời gọi này (không giữ Target qua lúc chờ duyệt hay qua nhiều bước):
 * kết nối có thể bị tắt, đổi chủ hay hết phạm vi space giữa chừng, và invokeOp không chọn lại.
 * Lời lỗi (`message`) chỉ có chữ cố định và mã HTTP, không có chữ của máy chủ ngoài. */
export async function invokeOp(d: InvokeDeps, t: Target, op: string, args: Record<string, unknown>, o: InvokeOpts): Promise<InvokeResult> {
  if (await blockedByRule(d.db, t, op)) return fail('before', 'CONNECTOR_DENIED', 'Luật của space chặn thao tác này', { detail: 'Luật của space chặn thao tác này.' })
  return t.spec ? invokeApi(d, t, op, args, o) : invokeMcp(d, t, op, args, o)
}

async function invokeApi(d: InvokeDeps, t: Target, op: string, args: Record<string, unknown>, o: InvokeOpts): Promise<InvokeResult> {
  const spec = t.spec!
  const def = spec.operations.find((x) => x.enabled && x.id === op && usableOpName(x.id))
  if (!def) return fail('before', 'CONNECTOR_CHANGED', 'Thao tác không còn trong nguồn này', { detail: `Không có thao tác ${op}. Dùng find_tool để xem các thao tác.` })
  const kind = kindOf(t.kind, def)
  if (!allowedPerm(t, { name: def.id, kind })) return fail('before', 'CONNECTOR_DENIED', 'Kết nối này không cho thao tác này', { detail: connectorDenied(t.label, def.id, t.permissions!) })
  if (o.expectKind === 'read' && kind === 'write') return fail('before', 'CONNECTOR_CHANGED', 'Thao tác đã đổi từ đọc sang ghi')
  if (kind === 'write' && o.writeBlocked) return fail('before', 'CONNECTOR_DENIED', 'Thao tác ghi không được phép ở đây', { detail: o.writeBlocked })
  const secret = t.connectionId ? await apiSecretOf(d.db, d.master, t.connectionId).catch(() => null) : null
  if (spec.auth.type !== 'none' && !secret) return fail('before', 'CONNECTOR_MISSING', 'Cần nối lại kết nối', { cause: 'NEEDS_REAUTH' })
  const net = d.sourceNet ? await d.sourceNet(t.orgId) : { allow: (await orgPolicyOf(d.db, t.orgId)).internalAllow, self: { cidrs: [], hostPorts: [] } }
  let stop: { cause: string; message: string } | null = null
  try { stop = (await o.beforeSend?.()) ?? null } catch { stop = { cause: 'CHECK_FAILED', message: 'Chưa kiểm lại được lần chạy trước khi gửi, thao tác chưa gửi' } }
  if (stop) return fail('before', 'CONNECTOR_DENIED', stop.message, { cause: stop.cause })
  let res: Awaited<ReturnType<typeof callApi>>
  // Lỗi lạ khi đã tới bước gọi mạng: không biết yêu cầu đi tới đâu, nên coi như có thể đã chạy; chữ cố định, không mang lời lỗi.
  try { res = await callApi({ spec, op: def, args, secret, net, label: t.label }) } catch { return fail('after', 'CONNECTOR_ERROR', 'Gặp lỗi không rõ khi gọi, chưa biết thao tác đã chạy hay chưa', { cause: 'UNKNOWN' }) }
  if (res.reauth && t.connectionId) {
    await d.db.transaction((tx) => setConnectionStatus(tx, t.connectionId!, 'needs_reauth'))
    // Đã gửi và máy chủ từ chối khoá rõ ràng; trừ thao tác ghi đã qua chuyển hướng (chặng trước có thể đã chạy).
    return fail(res.passed ? 'after' : 'rejected', 'CONNECTOR_MISSING', 'Cần nối lại kết nối', { status: res.status, cause: 'NEEDS_REAUTH' })
  }
  if (res.ok) return { ok: true, text: res.text, data: scrubDeep(dataOf(res.text), apiSecrets(spec, secret)) }
  const status = res.status
  const detail = res.text
  const tag = /^\[([A-Z_]+)\]/.exec(detail)?.[1]
  if (!res.sent) return fail('before', 'CONNECTOR_ERROR', 'Chưa gửi được yêu cầu tới nguồn', { detail, cause: tag === 'BAD_PARAMS' || tag === 'DENIED' ? tag : tag === 'DNS' ? 'NETWORK' : 'NOT_SENT' })
  if (res.passed || status === undefined || status >= 500 || UNSURE_STATUS.has(status)) {
    return fail('after', 'CONNECTOR_ERROR', status ? `Nguồn báo lỗi (HTTP ${status}), chưa biết thao tác đã chạy hay chưa` : 'Mất kết nối khi đang gọi, chưa biết thao tác đã chạy hay chưa', { status, detail, cause: tag === 'TIMEOUT' || tag === 'NETWORK' ? tag : 'SENT' })
  }
  // GraphQL trả 200 kèm errors: thao tác ghi chỉ là bị từ chối khi không có dữ liệu nào (data null hoặc mọi trường null); còn dữ liệu một phần thì có thể đã chạy.
  if (kind === 'write' && status < 400 && def.graphql && !dataAllNull(res.text)) return fail('after', 'CONNECTOR_ERROR', 'Nguồn trả lỗi kèm dữ liệu một phần, chưa biết thao tác đã chạy hay chưa', { status, detail, cause: 'SENT' })
  return fail('rejected', status === 401 || status === 403 ? 'CONNECTOR_DENIED' : 'CONNECTOR_ERROR', `Nguồn từ chối (HTTP ${status})`, { status, detail, cause: 'SENT' })
}

/** 408 (hết giờ chờ) và 499 (phía gọi đóng): máy chủ có thể đã xử lý, không tính là từ chối rõ. */
const UNSURE_STATUS = new Set([408, 499])
/** Mã lỗi JSON-RPC cho yêu cầu hỏng: -32600 yêu cầu sai, -32601 không có phương thức, -32602 tham số sai. */
const RPC_REJECT = new Set([-32600, -32601, -32602])
/** Thân GraphQL không có dữ liệu nào: `data` thiếu/null hoặc mọi trường cấp một đều null. */
function dataAllNull(text: string): boolean {
  const j = dataOf(text) as { data?: unknown } | null
  const data = j && typeof j === 'object' ? j.data : undefined
  if (data === null || data === undefined) return true
  return typeof data === 'object' && Object.values(data as Record<string, unknown>).every((v) => v === null)
}

async function invokeMcp(d: InvokeDeps, t: Target, op: string, args: Record<string, unknown>, o: InvokeOpts): Promise<InvokeResult> {
  const connectionId = t.connectionId
  if (!connectionId) return fail('before', 'CONNECTOR_MISSING', 'Chưa có kết nối')
  const net = d.net ?? DEFAULT_NET
  const used: string[] = []
  const snap = async () => { used.push(...await connectionSecrets(d.db, d.master, connectionId)); return used }
  const lost = async (e: unknown, called: boolean): Promise<InvokeResult> => {
    const code = e instanceof ConnectorError ? e.code : 'MCP_ERROR'
    const passed = e instanceof ConnectorError && e.passed === true
    if (code === 'NEEDS_REAUTH') {
      // Chưa gọi: chắc chưa gửi. Đã gọi và máy chủ từ chối khoá: rejected; nhưng POST đã qua chuyển hướng thì chặng trước có thể đã chạy: after.
      return fail(!called ? 'before' : passed ? 'after' : 'rejected', 'CONNECTOR_MISSING', 'Cần nối lại kết nối', { cause: code })
    }
    const msg = scrubSecrets(cut((e as Error)?.message ?? String(e), 500), await snap())
    const detail = code === 'UNSUPPORTED' ? `Nguồn ${t.label} chưa dùng được qua aris.` : `[${code}] Gọi ${t.label} lỗi: ${msg}`
    const status = e instanceof ConnectorError ? e.status : undefined
    // Lỗi tạm HTTP ở initialize/tools/list (429, 5xx, 408): chắc chưa gửi tools/call, thử lại được. Không trộn vào `status` của tools/call.
    const last = e instanceof ConnectorError ? e.lastStatus : undefined
    if (!called) return fail('before', 'CONNECTOR_ERROR', 'Chưa gửi được yêu cầu tới máy chủ', { detail, cause: last !== undefined && (last === 429 || last === 408 || last >= 500) ? 'HTTP_TEMP' : code })
    // Lỗi giao thức JSON-RPC thật (yêu cầu sai dạng, không có phương thức, tham số sai) trong HTTP 200: máy chủ từ chối rõ ràng. Mã khác: không biết.
    const rpc = e instanceof ConnectorError ? e.rpcCode : undefined
    if (rpc !== undefined && RPC_REJECT.has(rpc) && !passed) return fail('rejected', 'CONNECTOR_ERROR', 'Máy chủ từ chối yêu cầu (lỗi giao thức)', { detail, cause: code })
    if (status && status >= 400 && status < 500 && !passed && !UNSURE_STATUS.has(status)) return fail('rejected', status === 401 || status === 403 ? 'CONNECTOR_DENIED' : 'CONNECTOR_ERROR', `Máy chủ từ chối (HTTP ${status})`, { status, detail, cause: code })
    return fail('after', 'CONNECTOR_ERROR', status ? `Máy chủ báo lỗi (HTTP ${status}), chưa biết thao tác đã chạy hay chưa` : 'Mất kết nối khi đang gọi, chưa biết thao tác đã chạy hay chưa', { status, detail, cause: code })
  }
  await snap()
  let tools: CachedTool[] | null
  try { tools = await loadTools(d, t) } catch (e) { return lost(e, false) }
  const tool = tools?.find((x) => x.name === op)
  if (!tool) return fail('before', 'CONNECTOR_CHANGED', 'Thao tác không còn trong nguồn này', { detail: `Không có thao tác ${op}. Dùng find_tool để xem các thao tác.` })
  if (!allowedPerm(t, tool)) return fail('before', 'CONNECTOR_DENIED', 'Kết nối này không cho thao tác này', { detail: connectorDenied(t.label, op, t.permissions!) })
  if (o.expectKind === 'read' && tool.kind === 'write') return fail('before', 'CONNECTOR_CHANGED', 'Thao tác đã đổi từ đọc sang ghi')
  if (tool.kind === 'write' && o.writeBlocked) return fail('before', 'CONNECTOR_DENIED', 'Thao tác ghi không được phép ở đây', { detail: o.writeBlocked })
  await snap()
  let called = false
  let result: { content?: unknown; structuredContent?: unknown; isError?: unknown }
  // withConnection có thể chạy lại fn một lần sau khi ép làm mới token (401: máy chủ chưa làm gì).
  const abort: { v: { cause: string; message: string } | null } = { v: null }
  try {
    result = await withConnection(d.db, d.master, net, connectionId, async (c) => {
      // Ngay trước khi gửi (đã có token): chủ lời gọi kiểm lại lần chạy còn nguyên.
      let stop: { cause: string; message: string } | null = null
      try { stop = (await o.beforeSend?.()) ?? null } catch { stop = { cause: 'CHECK_FAILED', message: 'Chưa kiểm lại được lần chạy trước khi gửi, thao tác chưa gửi' } }
      if (stop) { abort.v = stop; throw new Error('aborted') }
      called = true
      return c.callTool({ name: op, arguments: args })
    })
  } catch (e) { return abort.v ? fail(called ? 'after' : 'before', 'CONNECTOR_DENIED', called ? 'Bị dừng sau khi đã gửi một lần, chưa biết thao tác đã chạy hay chưa' : abort.v.message, { cause: abort.v.cause }) : lost(e, called) }
  const secrets = await snap()
  const text = scrubSecrets(textOfResult(result), secrets)
  if (result.isError === true) return fail('rejected', 'CONNECTOR_ERROR', 'Máy chủ báo lỗi khi thực hiện thao tác', { detail: text, cause: 'isError' })
  // Che sâu cả khi data đọc từ text: chuỗi JSON có thể viết token bằng \uXXXX, chỉ lộ ra sau khi parse.
  const data = scrubDeep(result.structuredContent !== undefined ? result.structuredContent : dataOf(text), secrets)
  return { ok: true, text, data }
}
