import { eq, inArray } from 'drizzle-orm'
import type { TestSessions } from '../bot-test/spec-source.ts'
import { opTitle, type ToolPerm } from '@aris/contracts'
import type { SourceNet } from '@aris/contracts/source-egress'
import { orgPolicyOf, personOfTurn, resolveBotCapabilities, schema, WATCH_READONLY_TEXT, type ApiSpec, type Db } from '@aris/db'
import type { BridgeCall, BridgeResult } from '../computers/bridge-calls.ts'
import { HandError } from '../computers/hub.ts'
import type { ConnectorOp } from '../approvals/classify.ts'
import { isGroupSession, isGuestSession, personThreadOf, privateSession, type SessionKey } from '../session-key.ts'
import { isRoomSession } from '../session-thread.ts'
import { scrubSecrets } from './api-call.ts'
import { connectionSecrets, ConnectorError, type ConnectorNet } from './client.ts'
import { allowedPerm, connectorDenied, invokeOp, loadTools, type InvokeDeps, type InvokeResult, type Target } from './invoke.ts'
import type { ConnectRequests } from './connect-requests.ts'
import { kindOf, type ToolKind } from './kinds.ts'
import { usableOpName, type CachedTool } from './tools-cache.ts'

/** Mạng mặc định khi gọi máy chủ MCP: luật của safeFetch, 60 giây, 4 MiB. */
export const CONNECTOR_NET: ConnectorNet = { timeoutMs: 60_000, maxBytes: 4 << 20 }
/** find_tool trả tối đa chừng này thao tác. */
export const FIND_LIMIT = 10
/** Kết quả use_tool dài hơn thì cắt, kèm ghi chú. */
export const RESULT_LIMIT = 20_000
export const CUT_NOTE = '[đã cắt]'
/** Bản lưu thao tác cũ hơn thì làm mới nền, không chặn lượt. */
const STALE_MS = 24 * 3_600_000

/** Mô tả thao tác do nguồn ngoài viết: đánh dấu khi đưa model (spec Phần 4). */
export const EXTERNAL_NOTE = '[mô tả từ nguồn ngoài]'
const API_KINDS = new Set(['openapi', 'graphql'])

const CALLS = ['connectors.find', 'connectors.use'] as const
export type ConnectorCall = Omit<BridgeCall, 'tool'> & { tool: (typeof CALLS)[number] }
export const isConnectorCall = (tool: string): tool is ConnectorCall['tool'] => (CALLS as readonly string[]).includes(tool)

/** Một nguồn bot thấy trong lượt, kèm kết nối được chọn (nếu có). */
export interface Usable {
  connectorId: string; connectorKind: string; label: string; slug: string
  connectionId: string | null; status: 'ok' | 'needs_reauth' | 'revoked' | null; account: string
  /** Kết nối dùng chung của bot (bot_connection), và người sở hữu kết nối: chỉ người đó nối lại được. */
  shared: boolean; connectionOwner: string | null
  tools: CachedTool[] | null; fetchedAt: Date | null
  /** Quyền của kết nối dùng chung của công ty; null: không giới hạn (kết nối của người nhắn, kết nối riêng của chủ bot được gán). */
  permissions: ToolPerm[] | null
  orgId: string; spaceId: string
  /** Nguồn API: thao tác và kiểu đăng nhập (không có bí mật). */
  spec: ApiSpec | null
  /** Nguồn API không cần đăng nhập: gọi được khi không có kết nối. */
  open: boolean
}

/** Tool nằm trong quyền của kết nối (không giới hạn khi permissions null). */
const allowed = (u: Pick<Usable, 'permissions' | 'connectorKind'>, t: { name: string; kind: ToolKind }) => allowedPerm({ permissions: u.permissions, kind: u.connectorKind }, t)
export { connectorDenied }

/** Bỏ dấu, chữ thường: so khớp không phân biệt dấu. */
const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[đĐ]/g, 'd').toLowerCase()
const slugOf = (kind: string, label: string) => kind === 'google_gmail' ? 'gmail' : kind === 'google_calendar' ? 'calendar' : fold(label).replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'source'
const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max)}…` : s)

/** Khoảng cách sửa (Levenshtein) để gợi ý tên gần nhất khi model gõ sai. */
function distance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1))
    prev = cur
  }
  return prev[b.length]!
}
const closest = (name: string, names: string[]) => names.reduce<{ n: string; d: number } | null>((best, n) => {
  const d = distance(name.toLowerCase(), n.toLowerCase())
  return !best || d < best.d ? { n, d } : best
}, null)?.n

/** Câu trả cho model khi người của lượt chưa nối nguồn hay kết nối cần nối lại, và không chờ được thẻ Nối (không lần ra người, quá giờ, bị huỷ). */
export function notConnected(label: string, status: Usable['status']): string {
  return status === null
    ? `Người dùng chưa nối ${label}. Nhờ người dùng nối ${label} trong phần Kết nối rồi thử lại.`
    : `Người dùng chưa nối lại ${label}. Nhờ người dùng nối lại ${label} trong phần Kết nối rồi thử lại.`
}

/** Kết nối dùng chung của bot cần nối lại: chỉ người sở hữu kết nối nối lại được. */
export const sharedNeedsReauth = (label: string, owner: string) => `Kết nối dùng chung ${label} của bot cần ${owner} nối lại. Nhờ ${owner} nối lại ${label} trong phần Kết nối rồi thử lại.`

/** Người vừa nối qua thẻ: lời gọi này không chạy gì; model gọi lại thì lời gọi mới qua cửa duyệt từ đầu với loại thật của thao tác. */
export const connectedNow = (label: string, name: string) => `Người dùng đã nối ${label}. Lời gọi này chưa chạy gì; gọi lại use_tool với ${name} để làm tiếp.`

/** Schema tham số rút gọn cho find_tool: tên → kiểu, bắt buộc hay không, mô tả ngắn. */
function shortParams(schemaLike: unknown): Record<string, string> {
  const s = (schemaLike && typeof schemaLike === 'object' ? schemaLike : {}) as { properties?: unknown; required?: unknown }
  const props = s.properties && typeof s.properties === 'object' ? s.properties as Record<string, { type?: unknown; description?: unknown; enum?: unknown }> : {}
  const required = new Set(Array.isArray(s.required) ? s.required.map(String) : [])
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(props).slice(0, 20)) {
    const type = Array.isArray(v?.enum) ? v.enum.slice(0, 8).map((x) => JSON.stringify(x)).join('|') : Array.isArray(v?.type) ? v.type.join('|') : typeof v?.type === 'string' ? v.type : 'any'
    const desc = typeof v?.description === 'string' && v.description ? ` — ${cut(v.description, 80)}` : ''
    out[k] = `${type}${required.has(k) ? ', bắt buộc' : ''}${desc}`
  }
  return out
}

/** Che token của kết nối nếu máy chủ trả lại (thô, URL-encoded, base64). */
const scrub = (text: string, tokens: Array<string | null>) => scrubSecrets(text, tokens)

/** find_tool và use_tool: chọn kết nối theo người của lượt, đọc bản lưu thao tác, gọi máy chủ MCP. */
export class Connectors {
  /** Điều cửa duyệt đã thấy, theo (phiên, lượt, mã lời gọi); use_tool lấy ra một lần. Mất khi runtime khởi động lại: lời gọi khi đó bị từ chối, không gọi. */
  private bound = new Map<string, Resolution | null>()

  constructor(private o: {
    db: Db; master: Buffer; net?: ConnectorNet
    /** Che bí mật của bot trong kết quả trả model. */
    redact(botId: string): Promise<(text: string) => string>
    /** Đánh dấu lượt bị nhiễm sau thao tác đọc. */
    taint(p: { botId: string; runId: string; source: string }): Promise<void>
    /** Thẻ "Nối …" trong thread của người của lượt; thiếu thì chỉ báo chưa nối. */
    connect?: Pick<ConnectRequests, 'request'>
    /** Mạng gọi nguồn API theo công ty (internal_allow đọc lại mỗi lần); thiếu thì đọc org_policy, chỉ nhóm luôn chặn mặc định. */
    sourceNet?: (orgId: string) => Promise<SourceNet>
    /** NC16: phiên chạy thử dùng kết nối của spec nháp. */
    tests?: Pick<TestSessions, 'get'>
    /** NC21b: lượt Theo dõi chỉ được đọc và không đăng thẻ Nối. */
    isWatchRun?: (runId: string) => boolean
  }) {}

  private watching(runId: string | undefined): boolean { return !!runId && !!this.o.isWatchRun?.(runId) }

  private get net(): ConnectorNet { return this.o.net ?? CONNECTOR_NET }

  /** Nguồn bot thấy khi làm việc cho personId: theo resolveBotCapabilities (chặn, gán, của người nhắn, dùng chung, công tắc), đọc thẳng DB mỗi lần. */
  async usable(botId: string, personId: string | null, session?: SessionKey): Promise<Usable[]> {
    // NC16: phiên chạy thử dùng kết nối và công tắc "chỉ kết nối được gán" của spec nháp, không dùng của dòng bot.
    const ts = session ? await this.o.tests?.get(session) ?? null : null
    const override = ts ? { connectorsOnly: ts.spec.connectorsOnlyAssigned, connections: ts.spec.connections.map((c) => ({ connectorId: c.connectorId, connectionId: c.connectionId })) } : undefined
    const cap = await resolveBotCapabilities(this.o.db, { botId, personId, override })
    if (!cap) return []
    const out: Usable[] = []
    const slugs = new Set<string>()
    const apiIds = cap.connections.filter((c) => API_KINDS.has(c.kind)).map((c) => c.connectorId)
    const specs = new Map(apiIds.length ? (await this.o.db.select({ id: schema.connector.id, spec: schema.connector.spec }).from(schema.connector).where(inArray(schema.connector.id, apiIds))).map((r) => [r.id, r.spec]) : [])
    for (const c of cap.connections) {
      if (c.reason === 'blocked' || (c.reason === 'none' && !c.connectable)) continue
      const [conn] = c.connectionId ? await this.o.db.select({ cache: schema.connection.toolsCache, at: schema.connection.toolsFetchedAt }).from(schema.connection).where(eq(schema.connection.id, c.connectionId)) : []
      let slug = slugOf(c.kind, c.label)
      for (let i = 2; slugs.has(slug); i++) slug = `${slugOf(c.kind, c.label)}_${i}`
      slugs.add(slug)
      out.push({
        connectorId: c.connectorId, connectorKind: c.kind, label: c.label, slug,
        connectionId: c.connectionId, status: c.status, account: c.account,
        // Được gán và dùng chung của công ty: ai nhắn cũng dùng chung một kết nối (không cần chủ kết nối duyệt từng thao tác ghi, R14).
        shared: c.reason === 'assigned' || c.reason === 'company', connectionOwner: c.connectionOwner, permissions: c.permissions,
        // Bản lưu cũ (trước khi lọc tên lúc nạp) có thể còn tên có '@': bỏ ở đây cho mọi chỗ đọc.
        orgId: cap.orgId, spaceId: cap.spaceId, spec: API_KINDS.has(c.kind) ? specs.get(c.connectorId) ?? null : null, open: c.reason === 'open',
        // Nguồn API: thao tác lấy thẳng từ connector.spec (chỉ thao tác bật), mô tả đánh dấu nguồn ngoài.
        tools: API_KINDS.has(c.kind)
          ? (specs.get(c.connectorId)?.operations ?? []).filter((o) => o.enabled && usableOpName(o.id)).map((o) => ({ name: o.id, description: `${EXTERNAL_NOTE} ${o.description}`.trim(), inputSchema: o.params, kind: kindOf(c.kind, o) }))
          : conn?.cache?.tools ? conn.cache.tools.filter((t) => usableOpName(t.name)) : null,
        fetchedAt: API_KINDS.has(c.kind) ? new Date() : conn?.at ?? null,
      })
    }
    return out
  }

  /**
   * Người của lượt; phiên riêng không lần ra thì chủ bot. Phiên nhóm không lần ra người thì null: chỉ kết nối dùng chung của bot (R13),
   * vì kết quả trong nhóm ai cũng đọc, không được lùi về kết nối riêng của chủ bot.
   */
  private async person(botId: string, session: SessionKey, runId?: string): Promise<string | null> {
    // Phiên khách (GĐ 6D): không có người, không có kết nối nào.
    if (isGuestSession(session)) return null
    // Thread phòng (GĐ 6E3): lượt do tin nhóm kích hoạt — không lùi về kết nối của chủ phòng hay chủ bot, chỉ kết nối dùng chung.
    if (await isRoomSession(this.o.db, session)) return null
    const p = await personOfTurn(this.o.db, { session, runId })
    if (p) return p
    if (isGroupSession(session)) return null
    const [b] = await this.o.db.select({ ownerId: schema.bot.ownerId }).from(schema.bot).where(eq(schema.bot.id, botId))
    return b?.ownerId ?? null
  }

  /**
   * Nguồn có kết nối dùng được cho dòng persona của phiên (theo phiên, không theo lượt: dòng nằm trong phần đầu cache).
   * Phiên riêng của người khác chủ bot: theo người của thread (lượt được giao, lượt lịch của người đó cũng chạy ở đây).
   * Phiên nhóm: chỉ kết nối dùng chung. Phiên của chủ bot (`<bot>`) còn nhận lượt của người khác (bot engine agent, người được giao
   * không có thread riêng, lịch đặt hộ): find_tool, use_tool chọn kết nối theo người của từng lượt, nên dòng chỉ nêu tài khoản của kết nối
   * dùng chung (giống nhau với mọi người), còn kết nối theo người chỉ nêu tên nguồn, không nêu tài khoản.
   */
  async personaConnectors(botId: string, session: SessionKey): Promise<Array<{ label: string; account: string }>> {
    if (isGuestSession(session)) return []
    // Thread phòng: dòng persona không nêu tài khoản nào của chủ phòng (tool kết nối cũng bị cửa duyệt của lượt phòng chặn).
    if (await isRoomSession(this.o.db, session)) return []
    const personId = await personOfTurn(this.o.db, { session })
    const ownerSession = !isGroupSession(session) && !personThreadOf(session)
    return (await this.usable(botId, personId, session)).filter((u) => u.status === 'ok').map((u) => ({ label: u.label, account: ownerSession && !u.shared ? '' : u.account }))
  }

  /** Thao tác của một nguồn: bản lưu; chưa có thì nạp; cũ hơn 24 giờ thì làm mới nền. */
  private async toolsOf(u: Usable): Promise<CachedTool[] | null> {
    if (u.spec) return u.tools
    return loadTools(this.deps, u, u.tools ? { tools: u.tools, fetchedAt: u.fetchedAt } : undefined)
  }

  private get deps(): InvokeDeps { return { db: this.o.db, master: this.o.master, net: this.net, sourceNet: (orgId) => this.sourceNet(orgId) } }
  private targetOf(u: Usable, userId: string | null): Target {
    return { connectorId: u.connectorId, connectionId: u.connectionId, kind: u.connectorKind, label: u.label, shared: u.shared, permissions: u.permissions, spec: u.spec, orgId: u.orgId, spaceId: u.spaceId, userId: userId ?? '' }
  }

  /** Kết quả gọi: thành công thì nhiễm lượt rồi che, cắt; lỗi thì chữ chi tiết (đã che bí mật) qua che của bot; lượt nhiễm khi máy chủ có thể đã trả chữ. */
  private async finish(botId: string, runId: string | undefined, u: Usable, r: InvokeResult, waitConnect: () => Promise<{ ok: false; text: string }>): Promise<{ ok: boolean; text: string }> {
    const taint = async () => { if (runId) await this.o.taint({ botId, runId, source: `kết nối ${u.label}` }) }
    const shape = async (text: string) => {
      const out = (await this.o.redact(botId))(text)
      return out.length > RESULT_LIMIT ? `${out.slice(0, RESULT_LIMIT)}\n${CUT_NOTE}` : out
    }
    if (r.ok) { await taint(); return { ok: true, text: await shape(r.text) } }
    if (r.code === 'CONNECTOR_MISSING') return waitConnect()
    if (r.cause === 'UNSUPPORTED') return { ok: false, text: r.detail ?? r.message }
    // Nhiễm theo "đã gửi hoặc có chữ từ máy chủ", không theo mã lỗi: 403 có thân vẫn mang chữ ngoài tới bot. Chưa gửi mà lỗi MCP (nạp danh sách thao tác) cũng có thể kèm chữ của máy chủ.
    if (r.phase !== 'before' || (r.code === 'CONNECTOR_ERROR' && !u.spec)) await taint()
    if (r.code === 'CONNECTOR_CHANGED' && !r.detail) return { ok: false, text: CHANGED }
    return { ok: false, text: await shape(r.detail ?? r.message) }
  }

  /**
   * Thao tác mà một tên use_tool trỏ tới, theo người của lượt và kết nối hiện tại. null: tên sai cú pháp (không có `nguồn.thao_tác`), không bao giờ gọi được gì.
   * Nguồn lạ, chưa nối, cần nối lại, thao tác không có trong bản lưu: `callable` false và tính là ghi (khoá luật và so sánh vẫn có).
   */
  private async resolve(botId: string, session: SessionKey, runId: string | undefined, name: string): Promise<{ r: Resolution | null; u?: Usable; list: Usable[]; person: string | null }> {
    // Thao tác có '@' (hay khoảng trắng) không bao giờ gọi được: khoá luật của nó sẽ trùng khoá gắn người sở hữu (usableOpName).
    const m = /^([^.\s]+)\.([^@\s]+)$/.exec(name)
    const person = await this.person(botId, session, runId)
    const list = await this.usable(botId, person, session)
    if (!m) return { r: null, list, person }
    const [, slug, op] = m as unknown as [string, string, string]
    const u = list.find((x) => x.slug === slug)
    if (!u) return { r: { key: `?:${name}`, display: name, connectorId: null, connectionId: null, kind: 'write', callable: false, label: slug, account: '', title: op, owner: null }, list, person }
    // Kết nối riêng (không dùng chung qua bot): chỉ người sở hữu kết nối duyệt được thao tác ghi trên nó (R14).
    const base = { key: `${u.connectorId}:${op}`, display: `${u.slug}.${op}`, connectorId: u.connectorId, connectionId: u.connectionId, label: u.label, account: u.account, title: opTitle(u.connectorKind, op),
      owner: u.connectionId && !u.shared ? u.connectionOwner : null, connectorKind: u.connectorKind, opName: op }
    if (u.status !== 'ok' || (!u.connectionId && !u.open)) return { r: { ...base, kind: 'write', callable: false }, u, list, person }
    if (u.tools) {
      const hit = u.tools.find((t) => t.name === op)
      // Ngoài quyền của kết nối dùng chung: không gọi được, use_tool trả CONNECTOR_DENIED.
      if (hit && !allowed(u, hit)) return { r: { ...base, kind: hit.kind, callable: false, denied: u.permissions! }, u, list, person }
      return { r: hit ? { ...base, kind: hit.kind, callable: true } : { ...base, kind: 'write', callable: false }, u, list, person }
    }
    // Chưa có bản lưu: use_tool sẽ nạp rồi gọi. Gmail, Lịch theo bảng đặt sẵn; còn lại là ghi.
    const kind = kindOf(u.connectorKind, { name: op })
    if (!allowed(u, { name: op, kind })) return { r: { ...base, kind, callable: false, denied: u.permissions! }, u, list, person }
    return { r: { ...base, kind, callable: true }, u, list, person }
  }

  /**
   * Cho cửa duyệt: thao tác use_tool sẽ gọi (loại, nhãn thẻ, khoá luật). Kết quả được ghi theo (phiên, lượt, mã lời gọi) để use_tool
   * chỉ gọi đúng thao tác, đúng kết nối mà cửa duyệt đã thấy. Lần kiểm lặp của cùng lời gọi (runner khởi động lại) không ghi đè.
   */
  async resolveOp(p: { botId: string; session?: SessionKey; runId?: string; toolCallId?: string; name: string }): Promise<ConnectorOp | null> {
    const session = p.session ?? privateSession(p.botId)
    const { r } = await this.resolve(p.botId, session, p.runId, p.name)
    const k = bindKey(session, p.runId, p.toolCallId)
    if (!this.bound.has(k)) {
      this.bound.set(k, r)
      if (this.bound.size > BOUND_MAX) this.bound.delete(this.bound.keys().next().value!)
    }
    if (!r) return null
    const ownerName = r.owner ? (await this.o.db.select({ name: schema.user.name }).from(schema.user).where(eq(schema.user.id, r.owner)))[0]?.name ?? '' : undefined
    return { key: r.key, kind: r.kind, label: r.label, account: r.account, title: r.title, callable: r.callable, connectorKind: r.connectorKind, opName: r.opName, ...(r.connectionId ? { connectionId: r.connectionId } : {}), ...(r.owner ? { owner: r.owner, ownerName } : {}) }
  }

  async find(botId: string, session: SessionKey, runId: string | undefined, a: { query?: unknown; connector?: unknown }): Promise<string> {
    const list = await this.usable(botId, await this.person(botId, session, runId), session)
    const want = typeof a.connector === 'string' && a.connector.trim() ? fold(a.connector.trim()) : null
    const picked = want ? list.filter((u) => u.slug === want || fold(u.label) === want || fold(u.label).includes(want)) : list
    const unavailable: string[] = []
    const items: Array<{ name: string; description: string; params: Record<string, string>; kind: ToolKind; text: string; u: Usable }> = []
    for (const u of picked) {
      if (u.status !== 'ok') { unavailable.push(`${u.label} (${u.status === null ? 'chưa nối' : 'cần nối lại'})`); continue }
      let tools: CachedTool[] | null
      try { tools = await this.toolsOf(u) } catch (e) {
        if (e instanceof ConnectorError && e.code === 'NEEDS_REAUTH') unavailable.push(`${u.label} (cần nối lại)`)
        else unavailable.push(`${u.label} (không lấy được danh sách thao tác)`)
        continue
      }
      for (const t of tools ?? []) {
        // Tool ngoài quyền của kết nối dùng chung của công ty: không liệt kê.
        if (!allowed(u, t)) continue
        const description = cut(t.description ?? '', 200)
        items.push({ name: `${u.slug}.${t.name}`, description, params: shortParams(t.inputSchema), kind: t.kind, u, text: fold(`${u.slug} ${u.label} ${t.name.replace(/_/g, ' ')} ${t.description ?? ''}`) })
      }
    }
    const words = typeof a.query === 'string' ? fold(a.query).split(/[^a-z0-9]+/).filter(Boolean) : []
    const scored = items.map((it) => ({ it, score: words.filter((w) => it.text.includes(w)).length }))
    const matched = words.length ? scored.filter((x) => x.score > 0).sort((x, y) => y.score - x.score) : scored
    const pool = matched.length ? matched : scored
    const shown = pool.slice(0, FIND_LIMIT).map(({ it }) => it)
    // Mô tả và schema do máy chủ ngoài viết: nguồn không phải Google dựng sẵn thì nhiễm lượt như khi đọc nội dung ngoài.
    const outside = shown.find((it) => !FIRST_PARTY.has(it.u.connectorKind))
    if (outside && runId) await this.o.taint({ botId, runId, source: `kết nối ${outside.u.label}` })
    const results = shown.map((it) => ({ name: it.name, description: it.description, params: it.params, kind: it.kind }))
    // Mô tả và schema do máy chủ ngoài viết: che bí mật của bot như kết quả use_tool.
    return (await this.o.redact(botId))(JSON.stringify({
      results,
      ...(pool.length > FIND_LIMIT ? { more: pool.length - FIND_LIMIT } : {}),
      ...(words.length && !matched.length && results.length ? { note: 'Không thao tác nào khớp query; đây là các thao tác có sẵn.' } : {}),
      ...(unavailable.length ? { unavailable } : {}),
    }))
  }

  async use(botId: string, session: SessionKey, runId: string | undefined, a: { name?: unknown; args?: unknown; toolCallId?: unknown }): Promise<{ ok: boolean; text: string }> {
    if (typeof a.name !== 'string' || !a.name) throw new HandError('BAD_PARAMS', 'thiếu name (dạng nguồn.thao_tác, lấy từ find_tool)')
    if (a.args !== undefined && (a.args === null || typeof a.args !== 'object' || Array.isArray(a.args))) throw new HandError('BAD_PARAMS', 'args phải là object')
    const name = a.name, args = (a.args ?? {}) as Record<string, unknown>
    // Cửa duyệt đã thấy gì cho đúng lời gọi này: không có thì không gọi (runtime vừa khởi động lại, hoặc lời gọi không qua cửa duyệt).
    const k = bindKey(session, runId, typeof a.toolCallId === 'string' ? a.toolCallId : undefined)
    const seen = this.bound.get(k)
    const known = this.bound.has(k)
    this.bound.delete(k)
    const { r, u, list, person } = await this.resolve(botId, session, runId, name)
    const suggest = (names: string[]) => {
      const best = closest(name, names)
      return { ok: false, text: `Không có thao tác ${name}.${best ? ` Có phải ý bạn là ${best}?` : ''} Dùng find_tool để xem các thao tác.` }
    }
    const everything = () => list.flatMap((x) => (x.status === 'ok' ? (x.tools ?? []).filter((t) => allowed(x, t)).map((t) => `${x.slug}.${t.name}`) : []))
    // Cửa duyệt đã cho gọi trên một kết nối mà giờ không còn được chọn (quản trị tắt, bỏ gán, đổi quyền phạm vi): không gọi, không mời nối.
    if (known && seen?.callable && seen.connectionId && seen.connectionId !== (u?.connectionId ?? null)) return { ok: false, text: CHANGED }
    if (!r || !u) return suggest(everything())
    // Chưa nối hay cần nối lại: thẻ Nối trong thread của người của lượt, chờ. Không bao giờ chạy thao tác trong lời gọi này.
    const waitConnect = () => this.waitConnect(botId, session, runId, u, person, name)
    if (u.status !== 'ok' || (!u.connectionId && !u.open)) return waitConnect()
    if (r.denied) return { ok: false, text: connectorDenied(u.label, name.slice(name.indexOf('.') + 1), r.denied) }
    if (u.tools && !r.callable) return suggest(u.tools.filter((t) => allowed(u, t)).map((t) => `${u.slug}.${t.name}`))
    if (!known) return { ok: false, text: NOT_CHECKED }
    if (changed(seen, r)) return { ok: false, text: CHANGED }
    if (u.spec) return this.useApi(botId, runId, u, seen!, name, args, person, waitConnect)
    if (!u.connectionId) return waitConnect()
    let tools: CachedTool[] | null
    const connectionId = u.connectionId
    // Bí mật đã dùng cho lần thử, đọc trước và sau khi lỗi (làm mới ép buộc có thể xoay token giữa chừng): che cả cũ lẫn mới.
    const used: string[] = []
    const snap = async () => {
      used.push(...await connectionSecrets(this.o.db, this.o.master, connectionId))
      return used
    }
    await snap()
    try { tools = await this.toolsOf(u) } catch (e) { return isReauth(e) ? waitConnect() : this.failure(botId, runId, u, e, await snap()) }
    if (!tools) return { ok: false, text: `Nguồn ${u.label} chưa dùng được qua aris.` }
    const op = name.slice(name.indexOf('.') + 1)
    const tool = tools.find((t) => t.name === op)
    if (!tool) return suggest(tools.filter((t) => allowed(u, t)).map((t) => `${u.slug}.${t.name}`))
    // Bản lưu vừa nạp: kiểm lại quyền theo tool thật (loại có thể khác lúc duyệt).
    if (!allowed(u, tool)) return { ok: false, text: connectorDenied(u.label, op, u.permissions!) }
    // Bản lưu vừa nạp cho loại khác lúc duyệt: đọc thành ghi thì không gọi.
    if (seen!.kind === 'read' && tool.kind === 'write') return { ok: false, text: CHANGED }
    // Lượt Theo dõi chỉ đọc: chặn mọi thao tác ghi trước khi gọi máy chủ.
    if (tool.kind === 'write' && this.watching(runId)) return { ok: false, text: WATCH_READONLY_TEXT }
    return this.finish(botId, runId, u, await invokeOp(this.deps, this.targetOf(u, person), op, args, { expectKind: seen!.kind, ...(this.watching(runId) ? { writeBlocked: WATCH_READONLY_TEXT } : {}) }), waitConnect)
  }

  /** Mạng của nguồn API: internal_allow đọc lại mỗi lần gọi (admin sửa thì lượt sau theo ngay). */
  private async sourceNet(orgId: string): Promise<SourceNet> {
    if (this.o.sourceNet) return this.o.sourceNet(orgId)
    return { allow: (await orgPolicyOf(this.o.db, orgId)).internalAllow, self: { cidrs: [], hostPorts: [] } }
  }

  /** use_tool cho nguồn API: khoá mở trong bộ nhớ runtime lúc gọi, không xuống runner, không đưa model; 401/403 thì cần nối lại; không tự gọi lại. */
  private async useApi(botId: string, runId: string | undefined, u: Usable, seen: Resolution, name: string, args: Record<string, unknown>, person: string | null, waitConnect: () => Promise<{ ok: false; text: string }>): Promise<{ ok: boolean; text: string }> {
    const opName = name.slice(name.indexOf('.') + 1)
    const op = u.spec!.operations.find((o) => o.enabled && o.id === opName)
    if (!op) return { ok: false, text: `Không có thao tác ${name}. Dùng find_tool để xem các thao tác.` }
    const kind = kindOf(u.connectorKind, op)
    // Kiểm lại quyền theo thao tác thật lúc gọi (kết nối dùng chung chỉ đọc chặn thao tác ghi).
    if (!allowed(u, { name: op.id, kind })) return { ok: false, text: connectorDenied(u.label, op.id, u.permissions!) }
    if (seen.kind === 'read' && kind === 'write') return { ok: false, text: CHANGED }
    if (kind === 'write' && this.watching(runId)) return { ok: false, text: WATCH_READONLY_TEXT }
    // Khoá mở trong bộ nhớ runtime lúc gọi, không xuống runner, không đưa model; 401 thì cần nối lại; không tự gọi lại.
    const r = await invokeOp(this.deps, this.targetOf(u, person), opName, args, { expectKind: seen.kind })
    // Máy chủ ngoài đã nhận request (kết quả hay lỗi): nhiễm lượt như kết nối MCP. Chưa gửi được thì không nhiễm.
    if (!r.ok && r.cause === 'NOT_SENT') return { ok: false, text: (await this.o.redact(botId))(r.detail ?? r.message) }
    return this.finish(botId, runId, u, r, waitConnect)
  }

  /** Đăng thẻ Nối cho người của lượt và chờ; nối xong thì báo model gọi lại, còn lại báo chưa nối. */
  private async waitConnect(botId: string, session: SessionKey, runId: string | undefined, u: Usable, person: string | null, name: string): Promise<{ ok: false; text: string }> {
    const status = u.status === 'ok' ? 'needs_reauth' : u.status
    // Kết nối dùng chung của người khác cần nối lại: người của lượt không sửa được, không đăng thẻ cho họ (withConnection đã đặt needs_reauth).
    if (u.shared && u.connectionOwner && u.connectionOwner !== person) {
      const [o] = await this.o.db.select({ name: schema.user.name }).from(schema.user).where(eq(schema.user.id, u.connectionOwner))
      return { ok: false, text: sharedNeedsReauth(u.label, o?.name ?? 'người gắn kết nối') }
    }
    // Lượt Theo dõi chạy nền, không có người chờ thẻ: báo lỗi, scheduler sẽ tạm dừng và nhắc nối lại.
    if (this.watching(runId)) return { ok: false, text: 'Kết nối Google cần nối lại.' }
    if (!this.o.connect || !person) return { ok: false, text: notConnected(u.label, status) }
    const out = await this.o.connect.request(botId, runId, session, { connectorId: u.connectorId, personId: person, connectionId: u.connectionId })
    return { ok: false, text: out === 'connected' ? connectedNow(u.label, name) : notConnected(u.label, status) }
  }

  /** Lỗi khác NEEDS_REAUTH (use() đưa NEEDS_REAUTH sang thẻ Nối trước khi tới đây). */
  private async failure(botId: string, runId: string | undefined, u: Usable, e: unknown, tokens: string[]): Promise<{ ok: false; text: string }> {
    if (e instanceof ConnectorError && e.code === 'UNSUPPORTED') return { ok: false, text: `Nguồn ${u.label} chưa dùng được qua aris.` }
    // Lỗi có thể mang chữ của máy chủ: nhiễm lượt, che token, che bí mật.
    if (runId) await this.o.taint({ botId, runId, source: `kết nối ${u.label}` })
    const code = e instanceof ConnectorError || e instanceof HandError ? e.code : 'MCP_ERROR'
    const msg = scrub(cut((e as Error)?.message ?? String(e), 500), tokens)
    return { ok: false, text: (await this.o.redact(botId))(`[${code}] Gọi ${u.label} lỗi: ${msg}`) }
  }

  /** Bridge-call của find_tool, use_tool: chỉ cho bot thuộc space của runner. */
  async handleCall(scope: string, m: ConnectorCall): Promise<BridgeResult> {
    try {
      const [b] = await this.o.db.select({ spaceId: schema.bot.spaceId }).from(schema.bot).where(eq(schema.bot.id, m.botId))
      if (!b || `space:${b.spaceId}` !== scope) throw new HandError('DENIED', 'bot không thuộc runner này')
      const session = m.session ?? privateSession(m.botId)
      if (m.tool === 'connectors.find') return { type: 'computer.result', callId: m.callId, ok: true, text: await this.find(m.botId, session, m.runId, m.args ?? {}) }
      const r = await this.use(m.botId, session, m.runId, m.args ?? {})
      return { type: 'computer.result', callId: m.callId, ...r }
    } catch (e) {
      const code = e instanceof HandError ? e.code : 'INTERNAL'
      return { type: 'computer.result', callId: m.callId, ok: false, text: `[${code}] ${(e as Error).message}` }
    }
  }
}

/** Điều cửa duyệt đã thấy cho một lời gọi use_tool. */
interface Resolution { /** `<connectorId>:<thao tác>`: khoá luật, không đổi theo người xem hay thứ tự nguồn. */ key: string; /** `<nguồn>.<thao tác>` để hiện. */ display: string; connectorId: string | null; connectionId: string | null; kind: ToolKind; callable: boolean; label: string; account: string; title: string
  /** Người sở hữu kết nối riêng (không dùng chung): chỉ người đó duyệt được thao tác ghi. Kết nối dùng chung hay chưa có kết nối: null. */
  owner: string | null
  connectorKind?: string; opName?: string
  /** Thao tác ngoài quyền của kết nối dùng chung của công ty: quyền hiện có (để báo CONNECTOR_DENIED). */
  denied?: ToolPerm[] }
const isReauth = (e: unknown) => e instanceof ConnectorError && e.code === 'NEEDS_REAUTH'
const bindKey = (session: string, runId: string | undefined, toolCallId: string | undefined) => `${session}|${runId ?? ''}|${toolCallId ?? ''}`
const BOUND_MAX = 10_000
/** Hai nguồn Google dựng sẵn: mô tả thao tác do aris kiểm, không nhiễm lượt khi find_tool trả về. */
const FIRST_PARTY = new Set(['google_gmail', 'google_calendar'])
const NOT_CHECKED = 'Lời gọi này chưa qua cửa duyệt nên chưa gọi gì. Gọi lại use_tool nếu vẫn cần.'
const CHANGED = 'Kết nối hoặc thao tác đã đổi từ lúc kiểm duyệt nên chưa gọi gì. Gọi lại use_tool nếu vẫn cần.'
/** Lúc gọi khác lúc duyệt: lúc duyệt không gọi được gì, khác thao tác, khác kết nối, hay đọc thành ghi. */
function changed(seen: Resolution | null | undefined, live: Resolution): boolean {
  if (!seen?.callable) return true
  return seen.key !== live.key || seen.connectionId !== live.connectionId || (seen.kind === 'read' && live.kind === 'write')
}
