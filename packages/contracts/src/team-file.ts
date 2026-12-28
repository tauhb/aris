import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'
import { z } from 'zod'
import { Trigger } from './bot-file.ts'
import { Mascot, Thinking } from './models.ts'

/**
 * Tệp đội `.md`: frontmatter YAML giữ cấu trúc, thân Markdown giữ văn bản dài (chỉ dẫn, playbook, routine) theo tiêu đề.
 * Không bao giờ chứa bí mật, khoá API, id nội bộ, hội thoại, memory, quyền hay quyền máy tính; mọi object .strict().
 * Kênh và kết nối chỉ khai ("đội cần"), aris không tạo hay bật chúng.
 */
export const TEAM_FILE_FORMAT = 'aris.team'
export const TEAM_FILE_VERSION = 1
export const TEAM_FILE_MAX_BYTES = 1024 * 1024
/** Trần chuỗi ở RPC: rộng hơn 1 MB để tệp quá cỡ nhận câu tiếng Việt của parseTeamFile. */
export const TEAM_FILE_TRANSPORT_MAX = 4 * 1024 * 1024
export const TEAM_LIMITS = { bots: 20, groups: 10, playbooks: 50, routines: 50, channels: 20, connections: 30, instructions: 20_000, playbook: 20_000, routine: 64 * 1024 } as const
export const CHANNEL_KINDS = ['telegram', 'zalo_personal', 'zalo_bot', 'slack', 'lark', 'messenger', 'instagram', 'zalo_oa', 'web_widget'] as const
export const CONNECTION_KINDS = ['google_gmail', 'google_calendar', 'composio_app', 'mcp', 'openapi', 'graphql'] as const

const L = TEAM_LIMITS
const oneLine = (max: number) => z.string().trim().min(1, 'không được trống').max(max, `tối đa ${max} ký tự`).refine((s) => !/[\r\n]/.test(s), 'phải nằm trên một dòng')
const SKILL_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/

const Head = {
  format: z.literal(TEAM_FILE_FORMAT), version: z.literal(TEAM_FILE_VERSION),
  name: oneLine(100), description: z.string().max(500, 'tối đa 500 ký tự').default(''),
}
const BotBase = {
  name: oneLine(60), mascot: Mascot.default('aris'), description: z.string().max(200, 'tối đa 200 ký tự').default(''),
  thinking: Thinking.default(null), disabledTools: z.array(z.string().regex(/^[a-z][a-z0-9_]{0,63}$/, 'tên công cụ không hợp lệ')).max(100).default([]),
  models: z.array(z.string().max(400).regex(/^[^/\s]+\/\S+$/, 'phải có dạng host/tên-model, ví dụ api.anthropic.com/claude-sonnet-5-5')).max(5).default([]),
  playbooks: z.array(z.string().max(64)).max(L.playbooks).default([]),
}
const PlaybookBase = {
  name: z.string().max(64).regex(SKILL_NAME, 'tên playbook chỉ gồm chữ thường không dấu, số và dấu gạch ngang'),
  description: z.string().max(300, 'tối đa 300 ký tự').default(''),
}
const RoutineBase = { bot: oneLine(60), name: oneLine(200), schedule: Trigger, timezone: z.string().min(1).max(100), notify: z.enum(['always', 'when_new']) }
const GroupBase = { name: oneLine(100), members: z.array(oneLine(60)).min(2, 'nhóm cần ít nhất 2 bot').max(10, 'nhóm tối đa 10 bot') }
const ChannelBase = { kind: z.enum(CHANNEL_KINDS), name: oneLine(100), defaultBot: oneLine(60).optional(), note: z.string().max(300, 'tối đa 300 ký tự').optional() }
const ConnectionBase = {
  kind: z.enum(CONNECTION_KINDS), app: oneLine(100).optional(), label: oneLine(100).optional(),
  why: z.string().max(300, 'tối đa 300 ký tự').optional(), bots: z.array(oneLine(60)).max(L.bots).default([]),
}

const Frontmatter = z.object({
  ...Head,
  bots: z.array(z.object(BotBase).strict()).min(1, 'liệt kê ít nhất một bot').max(L.bots),
  groups: z.array(z.object(GroupBase).strict()).max(L.groups).default([]),
  playbooks: z.array(z.object(PlaybookBase).strict()).max(L.playbooks).default([]),
  routines: z.array(z.object(RoutineBase).strict()).max(L.routines).default([]),
  channels: z.array(z.object(ChannelBase).strict()).max(L.channels).default([]),
  connections: z.array(z.object(ConnectionBase).strict()).max(L.connections).default([]),
}).strict()

/** Dữ liệu đội đã gộp frontmatter với thân. */
export const TeamFile = z.object({
  ...Head,
  bots: z.array(z.object({ ...BotBase, instructions: z.string().max(L.instructions, `tối đa ${L.instructions} ký tự`) }).strict()).min(1, 'liệt kê ít nhất một bot').max(L.bots),
  groups: z.array(z.object(GroupBase).strict()).max(L.groups),
  playbooks: z.array(z.object({ ...PlaybookBase, content: z.string().min(1, 'không có nội dung').max(L.playbook, `tối đa ${L.playbook} ký tự`) }).strict()).max(L.playbooks),
  routines: z.array(z.object({ ...RoutineBase, instruction: z.string().min(1, 'không có nội dung').max(L.routine, `tối đa ${L.routine} ký tự`) }).strict()).max(L.routines),
  channels: z.array(z.object(ChannelBase).strict()).max(L.channels),
  connections: z.array(z.object(ConnectionBase).strict()).max(L.connections),
}).strict()
export type TeamFileData = z.output<typeof TeamFile>

export type TeamParse = { ok: true; file: TeamFileData } | { ok: false; error: string }
const fail = (error: string): { ok: false; error: string } => ({ ok: false, error })

/** Khoá so tên (bot, playbook, routine): NFC, gộp khoảng trắng, chữ thường. */
export const teamKey = (s: string): string => s.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase()

// ---------- câu lỗi ----------

const GENERIC: Record<string, string> = {
  invalid_type: 'sai kiểu dữ liệu', invalid_value: 'giá trị không hợp lệ', too_small: 'quá ngắn hoặc thiếu', too_big: 'quá dài hoặc quá nhiều',
  invalid_format: 'sai định dạng', invalid_union: 'không khớp mẫu nào', custom: 'không hợp lệ',
}
const where = (path: ReadonlyArray<PropertyKey>): string => path.map((p, i) => (typeof p === 'number' ? `[${p}]` : i === 0 ? String(p) : `.${String(p)}`)).join('')
function describeIssue(i: { code: string; path: ReadonlyArray<PropertyKey>; message: string; keys?: string[] }): string {
  // Câu của zod mặc định là tiếng Anh, bắt đầu bằng chữ hoa; câu tiếng Việt do ta đặt bắt đầu bằng chữ thường.
  const msg = i.code === 'unrecognized_keys' ? `trường lạ ${(i.keys ?? []).map((k) => `"${k}"`).join(', ')}`
    : /^[A-Z]/.test(i.message) ? (GENERIC[i.code] ?? 'không hợp lệ') : i.message
  const w = where(i.path)
  return w ? `${w}: ${msg}` : msg
}
const bad = (text: string) => fail(`${text.replace(/[.]+$/, '')}.`)

// ---------- thân Markdown ----------

type Fence = { ch: string; len: number } | null
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/
/** Trạng thái rào code sau một dòng. Rào mở bằng ``` không được có ` trong chuỗi thông tin; rào đóng cùng ký tự, không ngắn hơn, không kèm chữ. */
function stepFence(open: Fence, line: string): Fence {
  const m = FENCE.exec(line)
  if (!open) return m && !(m[1]![0] === '`' && m[2]!.includes('`')) ? { ch: m[1]![0]!, len: m[1]!.length } : null
  return m && m[1]![0] === open.ch && m[1]!.length >= open.len && m[2]!.trim() === '' ? null : open
}

const H_BOT = /^## Bot: (.+?)\s*$/
const H_PLAY = /^## Playbook: (.+?)\s*$/
const H_INS = /^### Chỉ dẫn\s*$/
const H_ROUTINE = /^### Routine: (.+?)\s*$/
const isDelimiter = (line: string) => H_BOT.test(line) || H_PLAY.test(line) || H_INS.test(line) || H_ROUTINE.test(line)

/** Bỏ dòng trống đầu và cuối (dòng chỉ có khoảng trắng cũng là dòng trống). */
export const trimBlank = (s: string): string => s.replace(/^(?:[ \t]*\n)+/, '').replace(/(?:\n[ \t]*)+$/, '').replace(/^[ \t]+$/, '')

/** Cả đoạn là đúng một khối code nhãn `aris` thì trả phần bên trong; không thì trả nguyên. */
export function unwrapAris(content: string): string {
  const lines = content.split('\n')
  const first = lines.length >= 2 ? FENCE.exec(lines[0]!) : null
  if (!first || first[2]!.trim() !== 'aris') return content
  let open = stepFence(null, lines[0]!)
  for (let i = 1; i < lines.length; i++) {
    open = stepFence(open, lines[i]!)
    if (open === null) return i === lines.length - 1 ? lines.slice(1, -1).join('\n') : content
  }
  return content
}

interface BodyBot { name: string; instructions: string | null; routines: Map<string, { name: string; text: string }> }
interface Body { bots: Map<string, BodyBot>; playbooks: Map<string, { name: string; text: string }> }

type Target = { kind: 'ins'; bot: string } | { kind: 'routine'; bot: string; key: string } | { kind: 'play'; key: string } | { kind: 'bot' } | null

function readBody(text: string): { ok: true; body: Body } | { ok: false; error: string } {
  const body: Body = { bots: new Map(), playbooks: new Map() }
  let top: { kind: 'bot'; key: string } | { kind: 'play'; key: string } | null = null
  let target: Target = null
  let buf: string[] = []
  const flush = () => {
    if (!target) { buf = []; return }
    const content = unwrapAris(trimBlank(buf.join('\n')))
    if (target.kind === 'ins') body.bots.get(target.bot)!.instructions = content
    else if (target.kind === 'routine') body.bots.get(target.bot)!.routines.get(target.key)!.text = content
    else if (target.kind === 'play') body.playbooks.get(target.key)!.text = content
    buf = []
  }
  let fence: Fence = null
  for (const line of text.split('\n')) {
    if (!fence) {
      const bot = H_BOT.exec(line), play = H_PLAY.exec(line)
      if (bot || play) {
        flush()
        const name = (bot ?? play)![1]!, key = teamKey(name)
        if (bot) {
          if (body.bots.has(key)) return bad(`Phần "## Bot: ${name}" xuất hiện hai lần`)
          body.bots.set(key, { name, instructions: null, routines: new Map() }); top = { kind: 'bot', key }; target = { kind: 'bot' }
        } else {
          if (body.playbooks.has(key)) return bad(`Phần "## Playbook: ${name}" xuất hiện hai lần`)
          body.playbooks.set(key, { name, text: '' }); top = { kind: 'play', key }; target = { kind: 'play', key }
        }
        continue
      }
      if (top?.kind === 'bot') {
        const cur = body.bots.get(top.key)!
        if (H_INS.test(line)) {
          flush()
          if (cur.instructions !== null) return bad(`"### Chỉ dẫn" xuất hiện hai lần trong "## Bot: ${cur.name}"`)
          cur.instructions = ''; target = { kind: 'ins', bot: top.key }
          continue
        }
        const rt = H_ROUTINE.exec(line)
        if (rt) {
          flush()
          const key = teamKey(rt[1]!)
          if (cur.routines.has(key)) return bad(`"### Routine: ${rt[1]}" xuất hiện hai lần trong "## Bot: ${cur.name}"`)
          cur.routines.set(key, { name: rt[1]!, text: '' }); target = { kind: 'routine', bot: top.key, key }
          continue
        }
      }
    }
    fence = stepFence(fence, line)
    // Văn xuôi trong "## Bot:" nhưng ngoài mọi "###" là lời giải thích: target 'bot' không ghi đi đâu.
    if (target && target.kind !== 'bot') buf.push(line)
  }
  flush()
  return { ok: true, body }
}

/** Dòng giống tiêu đề phân đoạn nằm ngoài khối code, hoặc khối code bỏ ngỏ, hoặc cả đoạn là khối `aris`: bộ ghi phải bọc. */
export function needsWrap(content: string): boolean {
  let fence: Fence = null
  for (const line of content.split('\n')) {
    if (!fence && isDelimiter(line)) return true
    fence = stepFence(fence, line)
  }
  return fence !== null || unwrapAris(content) !== content
}

// ---------- frontmatter ----------

function splitFrontmatter(text: string): { block: string; body: string } | null {
  const lines = text.split('\n')
  if (lines[0]?.trimEnd() !== '---') return null
  for (let i = 1; i < lines.length; i++) {
    if (lines[i]!.trimEnd() === '---') return { block: lines.slice(1, i).join('\n'), body: lines.slice(i + 1).join('\n') }
  }
  return null
}

const normalize = (input: string): string => (input.charCodeAt(0) === 0xfeff ? input.slice(1) : input).replace(/\r\n?/g, '\n')

// ---------- kiểm tham chiếu ----------

/** Tên trùng và tham chiếu thiếu; trả câu lỗi đầu tiên hoặc null. */
function checkRefs(d: TeamFileData): string | null {
  const bots = new Set<string>()
  for (const [i, b] of d.bots.entries()) {
    const k = teamKey(b.name)
    if (bots.has(k)) return `bots[${i}].name: tên bot "${b.name}" bị trùng (không phân biệt hoa thường)`
    bots.add(k)
  }
  const plays = new Set<string>()
  for (const [i, p] of d.playbooks.entries()) {
    if (plays.has(p.name)) return `playbooks[${i}].name: playbook "${p.name}" bị trùng`
    plays.add(p.name)
  }
  for (const [i, b] of d.bots.entries()) {
    for (const p of b.playbooks) if (!plays.has(p)) return `bots[${i}].playbooks: playbook "${p}" chưa khai trong playbooks`
    if (new Set(b.playbooks).size !== b.playbooks.length) return `bots[${i}].playbooks: một playbook chỉ gán một lần`
  }
  for (const [i, g] of d.groups.entries()) {
    const seen = new Set<string>()
    for (const m of g.members) {
      if (!bots.has(teamKey(m))) return `groups[${i}].members: bot "${m}" không có trong bots`
      if (seen.has(teamKey(m))) return `groups[${i}].members: bot "${m}" xuất hiện hai lần`
      seen.add(teamKey(m))
    }
  }
  const routineKeys = new Set<string>()
  for (const [i, r] of d.routines.entries()) {
    if (!bots.has(teamKey(r.bot))) return `routines[${i}].bot: bot "${r.bot}" không có trong bots`
    const k = `${teamKey(r.bot)}\u0000${teamKey(r.name)}`
    if (routineKeys.has(k)) return `routines[${i}].name: routine "${r.name}" của bot "${r.bot}" bị trùng`
    routineKeys.add(k)
  }
  for (const [i, c] of d.channels.entries()) if (c.defaultBot && !bots.has(teamKey(c.defaultBot))) return `channels[${i}].defaultBot: bot "${c.defaultBot}" không có trong bots`
  for (const [i, c] of d.connections.entries()) for (const b of c.bots) if (!bots.has(teamKey(b))) return `connections[${i}].bots: bot "${b}" không có trong bots`
  return null
}

/** Kiểm dữ liệu đã gộp (schema và tham chiếu). Dùng khi export tự kiểm và sau khi gộp ở parseTeamFile. */
export function validateTeamFile(data: unknown): TeamParse {
  const r = TeamFile.safeParse(data)
  if (!r.success) return bad(`Tệp đội không đúng định dạng ở ${describeIssue(r.error.issues[0] as never)}`)
  const ref = checkRefs(r.data)
  return ref ? bad(`Tệp đội không đúng định dạng ở ${ref}`) : { ok: true, file: r.data }
}

/** Đọc tệp đội. Mọi lỗi là câu tiếng Việt nêu đúng chỗ. */
export function parseTeamFile(input: string): TeamParse {
  if (new TextEncoder().encode(input).length > TEAM_FILE_MAX_BYTES) return fail('Tệp quá 1 MB.')
  const text = normalize(input)
  const fm = splitFrontmatter(text)
  if (!fm) return fail('Tệp đội phải mở đầu bằng khối frontmatter giữa hai dòng ---.')
  let raw: unknown
  try { raw = parseYaml(fm.block, { maxAliasCount: 0 }) } catch (e) {
    return fail(`Phần frontmatter không phải YAML hợp lệ: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}`)
  }
  const head = raw as { format?: unknown; version?: unknown } | null
  if (!head || typeof head !== 'object' || head.format !== TEAM_FILE_FORMAT) return fail('Đây không phải tệp đội của aris.')
  if (head.version !== TEAM_FILE_VERSION) return fail(`Tệp đội bản ${String(head.version)} chưa đọc được, aris đọc bản ${TEAM_FILE_VERSION}.`)
  const f = Frontmatter.safeParse(raw)
  if (!f.success) return bad(describeIssue(f.error.issues[0] as never))
  const fmData = f.data

  const rb = readBody(fm.body)
  if (!rb.ok) return rb
  const body = rb.body

  // Tên trùng thì báo trước khi đối chiếu thân (câu "bị trùng" rõ hơn "thiếu phần").
  const names = new Set<string>()
  for (const [i, b] of fmData.bots.entries()) {
    if (names.has(teamKey(b.name))) return bad(`bots[${i}].name: tên bot "${b.name}" bị trùng (không phân biệt hoa thường)`)
    names.add(teamKey(b.name))
  }
  const bots: TeamFileData['bots'] = []
  for (const b of fmData.bots) {
    const sec = body.bots.get(teamKey(b.name))
    if (!sec) return bad(`Thiếu phần "## Bot: ${b.name}" trong thân tệp`)
    bots.push({ ...b, instructions: sec.instructions ?? '' })
  }
  for (const sec of body.bots.values()) if (!names.has(teamKey(sec.name))) return bad(`Phần "## Bot: ${sec.name}" không có trong danh sách bots ở đầu tệp`)
  const playbooks: TeamFileData['playbooks'] = []
  for (const [i, p] of fmData.playbooks.entries()) {
    const sec = body.playbooks.get(teamKey(p.name))
    if (!sec) return bad(`playbooks[${i}]: thiếu phần "## Playbook: ${p.name}" trong thân tệp`)
    if (!sec.text.trim()) return bad(`playbooks[${i}]: playbook "${p.name}" không có nội dung`)
    playbooks.push({ ...p, content: sec.text })
  }
  const playNames = new Set(fmData.playbooks.map((p) => teamKey(p.name)))
  for (const sec of body.playbooks.values()) if (!playNames.has(teamKey(sec.name))) return bad(`Phần "## Playbook: ${sec.name}" không có trong danh sách playbooks ở đầu tệp`)
  const routines: TeamFileData['routines'] = []
  for (const [i, r] of fmData.routines.entries()) {
    const botSec = body.bots.get(teamKey(r.bot))
    if (!botSec) return bad(`routines[${i}].bot: bot "${r.bot}" không có trong bots`)
    const sec = botSec.routines.get(teamKey(r.name))
    if (!sec) return bad(`routines[${i}]: thiếu phần "### Routine: ${r.name}" trong "## Bot: ${botSec.name}"`)
    if (!sec.text.trim()) return bad(`routines[${i}]: routine "${r.name}" không có nội dung`)
    routines.push({ ...r, instruction: sec.text })
  }
  const known = new Set(fmData.routines.map((r) => `${teamKey(r.bot)}\u0000${teamKey(r.name)}`))
  for (const [bk, sec] of body.bots) for (const [rk, rs] of sec.routines) if (!known.has(`${bk}\u0000${rk}`)) return bad(`Phần "### Routine: ${rs.name}" trong "## Bot: ${sec.name}" không có trong danh sách routines ở đầu tệp`)

  return validateTeamFile({ ...fmData, bots, playbooks, routines })
}

// ---------- bộ ghi ----------

const canonText = (s: string): string => trimBlank(s.replace(/\r\n?/g, '\n'))

/** Khối ở thân: nguyên văn nếu đọc lại được đúng, không thì bọc trong khối ```aris rào dài hơn mọi chuỗi backtick trong nội dung. */
function block(content: string): string {
  if (!needsWrap(content)) return content
  const run = Math.max(0, ...(content.match(/`+/g) ?? []).map((m) => m.length))
  const rail = '`'.repeat(Math.max(3, run + 1))
  return `${rail}aris\n${content}\n${rail}`
}

/** Ghi tệp đội. Dữ liệu đã được kiểm (validateTeamFile); đọc lại ra đúng dữ liệu (sau khi bỏ dòng trống đầu/cuối và đổi CRLF thành LF). */
export function serializeTeamFile(data: TeamFileData): string {
  const fm: Record<string, unknown> = { format: TEAM_FILE_FORMAT, version: TEAM_FILE_VERSION, name: data.name }
  if (data.description) fm.description = data.description
  fm.bots = data.bots.map((b) => ({
    name: b.name, mascot: b.mascot,
    ...(b.description ? { description: b.description } : {}),
    ...(b.thinking !== null ? { thinking: b.thinking } : {}),
    ...(b.disabledTools.length ? { disabledTools: b.disabledTools } : {}),
    ...(b.models.length ? { models: b.models } : {}),
    ...(b.playbooks.length ? { playbooks: b.playbooks } : {}),
  }))
  if (data.groups.length) fm.groups = data.groups.map((g) => ({ name: g.name, members: g.members }))
  if (data.playbooks.length) fm.playbooks = data.playbooks.map((p) => ({ name: p.name, ...(p.description ? { description: p.description } : {}) }))
  if (data.routines.length) fm.routines = data.routines.map((r) => ({ bot: r.bot, name: r.name, schedule: r.schedule, timezone: r.timezone, notify: r.notify }))
  if (data.channels.length) fm.channels = data.channels.map((c) => ({ kind: c.kind, name: c.name, ...(c.defaultBot ? { defaultBot: c.defaultBot } : {}), ...(c.note ? { note: c.note } : {}) }))
  if (data.connections.length) fm.connections = data.connections.map((c) => ({
    kind: c.kind, ...(c.app ? { app: c.app } : {}), ...(c.label ? { label: c.label } : {}), ...(c.why ? { why: c.why } : {}), ...(c.bots.length ? { bots: c.bots } : {}),
  }))
  const yaml = stringifyYaml(fm, { lineWidth: 0 }).trimEnd()

  const parts: string[] = [`# ${data.name}`]
  // Mô tả ở thân dạng trích dẫn: dòng bắt đầu bằng "> " không bao giờ giống tiêu đề phân đoạn.
  if (data.description) parts.push(data.description.replace(/\r\n?/g, '\n').split('\n').map((l) => `> ${l}`).join('\n'))
  for (const b of data.bots) {
    parts.push(`## Bot: ${b.name}`)
    const ins = canonText(b.instructions)
    if (ins) parts.push('### Chỉ dẫn', block(ins))
    for (const r of data.routines.filter((x) => teamKey(x.bot) === teamKey(b.name))) parts.push(`### Routine: ${r.name}`, block(canonText(r.instruction)))
  }
  for (const p of data.playbooks) parts.push(`## Playbook: ${p.name}`, block(canonText(p.content)))
  return `---\n${yaml}\n---\n${parts.join('\n\n')}\n`
}

/** Tên tệp không dấu: 'Đội Bán hàng' → 'doi-ban-hang.aris-team.md'. */
export function teamFileName(name: string): string {
  const slug = name.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[đĐ]/g, 'd').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '')
  return `${slug || 'doi'}.aris-team.md`
}

// ---------- đường dẫn GitHub ----------

/**
 * Đổi đường dẫn tệp .md trên GitHub công khai sang dạng raw để trình duyệt tải. Chỉ nhận github.com (blob) và raw.githubusercontent.com,
 * https, không tài khoản hay cổng; bỏ query và hash. Server không bao giờ tải đường dẫn này.
 */
export function githubRawUrl(input: string): { ok: true; url: string } | { ok: false; error: string } {
  const no = (error: string) => ({ ok: false as const, error })
  let u: URL
  try { u = new URL(input.trim()) } catch { return no('Đường dẫn không hợp lệ. Dán địa chỉ đầy đủ, bắt đầu bằng https://.') }
  if (u.protocol !== 'https:') return no('Chỉ nhận đường dẫn https://.')
  if (u.username || u.password || u.port) return no('Đường dẫn không được có tài khoản hay cổng.')
  const seg = u.pathname.split('/').filter(Boolean)
  let rest: string[]
  if (u.hostname === 'github.com') {
    if (seg[2] === 'tree') return no('Đây là thư mục. Mở tệp .md rồi dán đường dẫn của tệp.')
    if (seg[2] !== 'blob' || seg.length < 5) return no('Chỉ nhận đường dẫn tới một tệp: github.com/chủ/kho/blob/nhánh/tệp.md')
    rest = [seg[0]!, seg[1]!, ...seg.slice(3)]
  } else if (u.hostname === 'raw.githubusercontent.com') {
    if (seg.length < 4) return no('Chỉ nhận đường dẫn tới một tệp: raw.githubusercontent.com/chủ/kho/nhánh/tệp.md')
    rest = seg
  } else return no('Chỉ nhận github.com và raw.githubusercontent.com.')
  if (!rest[rest.length - 1]!.toLowerCase().endsWith('.md')) return no('Tệp phải có đuôi .md.')
  return { ok: true, url: `https://raw.githubusercontent.com/${rest.join('/')}` }
}
