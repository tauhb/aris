// NC23a: threads.search — tìm trong nội dung tin nhắn cho web (chat riêng, api và nhóm trong các space người xem là thành viên).
// Lõi tìm nằm ở @aris/db (searchMessages); đây nối thêm thông tin hiển thị (tên, linh vật, nhóm) và số thứ tự tin để nhảy tới.
import { ORPCError } from '@orpc/server'
import { and, eq, inArray, isNull } from 'drizzle-orm'
import { foldSearch, searchMessages, schema, searchCursorTime, SearchCursorError, withTenant } from '@aris/db'
import type { MessageHit } from '@aris/contracts'
import type { UserCtx } from './send.ts'

const LIMIT = 8
const SNIPPET = 120

/** Nhãn che do server gắn: `[khoá bị che · N ký tự]`, `[bí mật: tên]`. Không chẻ và không đụng vào bên trong. */
const LABEL = /\[(?:khoá bị che · \d+ ký tự|bí mật: [^\]]*)\]/g
const PH0 = '\uE000', PH1 = '\uE001'
/**
 * Bỏ dấu markdown nhẹ: chỉ cặp nhấn mạnh (**x**, *x*, __x__, _x_ có khoảng trắng), `, # > - * + và "1." đầu dòng, [chữ](đường dẫn) thành chữ.
 * `*` hay `_` lẻ, định danh (__init__, snake_case, /tmp/_a/) giữ nguyên. Nhãn che được thay bằng ký hiệu giữ chỗ rồi trả lại; gộp khoảng trắng; NFC.
 */
function plainMarkdown(raw: string) {
  const labels: string[] = []
  let s = raw.normalize('NFC').replace(LABEL, (m) => { labels.push(m); return `${PH0}${labels.length - 1}${PH1}` })
  s = s
    .replace(/!?\[([^\]]*)\]\((?:[^()\s]|\([^()\s]*\))*\)/g, '$1')
    .replace(/^[ \t]*(?:#{1,6}[ \t]+|(?:>[ \t]?)+|[-*+][ \t]+|\d{1,3}[.)][ \t]+)/gm, '')
    .replace(/`+/g, '')
    .replace(/(?<![\p{L}\p{N}*])(\*{1,3})(?=[^\s*])([^*\n]*?[^\s*])\1(?![\p{L}\p{N}*])/gu, '$2')
    .replace(/(?<![\p{L}\p{N}_])(_{1,3})(?=[^\s_])([^_\n]*?[^\s_])\1(?![\p{L}\p{N}_])/gu, (m, _u, inner: string) => /\s/.test(inner) ? inner : m)
    .replace(/\s+/g, ' ').trim()
  return s.replace(new RegExp(`${PH0}(\\d+)${PH1}`, 'g'), (_m, i: string) => labels[Number(i)]!)
}

/** Tối đa 120 ký tự (theo code point) quanh chỗ khớp, đã bỏ markdown; có "…" ở mép bị cắt (nội dung tối đa 118). So chữ bỏ dấu theo từng ký tự để chỉ số khớp với chuỗi gốc. Không chẻ nhãn che. */
export function trimSnippet(raw: string, q: string) {
  const s = plainMarkdown(raw)
  const chars = Array.from(s)
  if (chars.length <= SNIPPET) return s
  const W = SNIPPET - 2
  const folded: string[] = [], map: number[] = []
  chars.forEach((c, i) => { for (const f of foldSearch(c)) { folded.push(f); map.push(i) } })
  const pq = plainMarkdown(q) || q.normalize('NFC')
  const joined = folded.join(''), hit = joined.indexOf(foldSearch(pq))
  // `hit` là chỉ số UTF-16; mỗi phần tử của `folded` là một code point nên đổi sang chỉ số phần tử.
  const at = hit < 0 ? -1 : Array.from(joined.slice(0, hit)).length
  const qLen = Array.from(pq).length
  const hitA = at < 0 ? 0 : map[at]!, hitB = at < 0 ? 0 : hitA + qLen
  let start = at < 0 ? 0 : Math.max(0, Math.min(hitA - Math.floor((W - qLen) / 2), chars.length - W))
  let end = Math.min(chars.length, start + W)
  // Ưu tiên cắt ở khoảng trắng gần nhất (trong 12 ký tự) nếu không làm mất chỗ khớp.
  if (start > 0) { for (let i = start; i < Math.min(start + 12, hitA); i++) if (chars[i - 1] === ' ') { start = i; break } }
  if (end < chars.length) { for (let i = end; i > Math.max(end - 12, hitB); i--) if (chars[i] === ' ') { end = i; break } }
  // Mốc nhãn theo chỉ số code point.
  const offs: Array<[number, number]> = []
  for (const m of s.matchAll(LABEL)) { const a0 = Array.from(s.slice(0, m.index)).length; offs.push([a0, a0 + Array.from(m[0]).length]) }
  for (const [a0, b0] of offs) {
    // Thu vào trong để giữ ≤ 120 ký tự: bỏ cả nhãn nếu mép cắt rơi giữa nhãn.
    if (start > a0 && start < b0) start = b0
    if (end > a0 && end < b0) end = a0
  }
  return `${start > 0 ? '…' : ''}${chars.slice(start, end).join('').trim()}${end < chars.length ? '…' : ''}`
}

export async function searchChat(context: UserCtx, input: { q: string; cursor?: string }, signal?: AbortSignal): Promise<{ hits: MessageHit[]; more: boolean; cursor: string | null; scannedTo: string | null }> {
  const sys = context.deps.systemDb
  const spaces = await sys.select({ id: schema.spaceMember.spaceId }).from(schema.spaceMember).where(and(eq(schema.spaceMember.userId, context.user.id), eq(schema.spaceMember.orgId, context.tenant.orgId)))
  const spaceIds = spaces.map((s) => s.id)
  let r: Awaited<ReturnType<typeof searchMessages>>
  try {
    r = await searchMessages((fn) => withTenant(context.deps.appDb, context.tenant, fn), context.deps.env.masterKey,
      { userId: context.user.id, spaceIds, q: input.q, cursor: input.cursor, groups: true, limit: LIMIT, signal })
  } catch (e) {
    if (e instanceof SearchCursorError) throw new ORPCError('BAD_REQUEST', { message: e.message })
    throw e
  }
  // `more` = còn tin cũ hơn chưa quét; con trỏ để quét tiếp.
  const rest = { more: !!r.cursor, cursor: r.cursor, scannedTo: r.cursor ? searchCursorTime(r.cursor) : null }
  if (!r.results.length) return { hits: [], ...rest }
  const T = schema.thread, G = schema.botGroup, B = schema.bot
  const threadIds = [...new Set(r.results.map((h) => h.threadId))]
  const [threads, groups] = await Promise.all([
    sys.select({ id: T.id, botId: T.botId }).from(T).where(inArray(T.id, threadIds)),
    sys.select({ id: G.id, threadId: G.threadId, name: G.name }).from(G).where(inArray(G.threadId, threadIds)),
  ])
  const botIds = [...new Set(threads.flatMap((t) => (t.botId ? [t.botId] : [])))]
  const [members, bots] = await Promise.all([
    groups.length
      ? sys.select({ groupId: schema.groupMember.groupId, botId: schema.groupMember.botId, mascot: B.mascot }).from(schema.groupMember)
        .innerJoin(B, eq(B.id, schema.groupMember.botId)).where(and(inArray(schema.groupMember.groupId, groups.map((g) => g.id)), isNull(schema.groupMember.removedAt)))
      : Promise.resolve([]),
    botIds.length ? sys.select({ id: B.id, name: B.name, mascot: B.mascot }).from(B).where(inArray(B.id, botIds)) : Promise.resolve([]),
  ])
  const threadOf = new Map(threads.map((t) => [t.id, t])), groupOf = new Map(groups.map((g) => [g.threadId, g]))
  const botOf = new Map(bots.map((b) => [b.id, b]))
  const hits: MessageHit[] = r.results.flatMap((h) => {
    const g = groupOf.get(h.threadId), t = threadOf.get(h.threadId)
    const b = !g && t?.botId ? botOf.get(t.botId) : undefined
    if (!g && !b) return []
    const base = { messageId: h.messageId, seq: h.seq, kind: g ? 'group' as const : h.kind === 'api' ? 'api' as const : 'bot' as const, threadId: h.threadId, snippet: trimSnippet(h.snippet, input.q), at: h.at }
    return [g
      ? { ...base, botId: null, groupId: g.id, title: g.name, mascot: null, members: members.filter((m) => m.groupId === g.id).map((m) => ({ botId: m.botId, mascot: m.mascot })) }
      : { ...base, botId: b!.id, groupId: null, title: b!.name, mascot: b!.mascot }]
  })
  return { hits, ...rest }
}
