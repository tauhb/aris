// NC19 Workflow kéo-thả: đồ, loại bước, cổng ra, biến mẫu. Dùng chung web, API, db, runtime.
// Không import @aris/db và không dùng node:crypto (tệp này chạy cả trên trình duyệt).
import { z } from 'zod'
import { FilterZ, SortZ } from './tables.ts'
import { parseFormula, type Node } from './formula/parse.ts'
import { replaceVars, varsIn, type VarRef } from './varrefs.ts'
import { dominators, reachableFrom, regionsOf, topoReachable, virtualEdgesOf } from './workflow-graph.ts'

export const WORKFLOW_LIMITS = {
  perSpace: 100, steps: 60, stepDataBytes: 64 * 1024, versionsKept: 50, runningPerSpace: 20, realRunsPerHour: 200,
  historyDays: 90, eventDays: 7, waitMaxMinutes: 43_200, waitMaxHours: 720, botTimeoutMin: { min: 1, max: 1440, def: 60 },
  formPerMinutePerIp: 10, formPerHour: 200, linkDataBytes: 8 * 1024, channelPerHour: 60, name: 80, description: 500, note: 200,
  /** NC25b Email tới: quét 5 phút một lần, tối đa 20 thư mỗi lượt và 60 thư (lần chạy) mỗi giờ mỗi workflow. */
  mailPerScan: 20, mailPerHour: 60, mailPerSenderHour: 5, mailScanMinutes: 5,
} as const

export const STEP_KINDS = [
  'trigger.manual', 'trigger.schedule', 'trigger.webhook', 'trigger.table_row', 'trigger.channel', 'trigger.form',
  'bot.task', 'logic.if', 'logic.switch', 'ai.classify', 'wait.approval', 'wait.delay', 'wait.link', 'wait.email', 'table.write', 'send.message',
  'table.read', 'data.transform', 'connector.call',
  'trigger.call', 'flow.call', 'flow.each', 'flow.parallel', 'flow.join', 'flow.return',
  'trigger.email',
] as const
export type StepKind = (typeof STEP_KINDS)[number]
export const isTriggerKind = (k: string): k is Extract<StepKind, `trigger.${string}`> => k.startsWith('trigger.')
/** NC25: bước điều khiển luồng (gọi con, lặp, song song, gộp, trả kết quả). Chỉ chèn dòng trong giao dịch, không làm gì ra ngoài (R5). */
export const isFlowKind = (k: string): k is Extract<StepKind, `flow.${string}`> => k.startsWith('flow.')
/** Biến phần tử của bước Lặp: lưu `{{item.…}}` (trong `inputs` của flow.each), hiện `{{Phần tử.…}}`. */
export const ITEM_ALIAS = 'Phần tử'
export const ITEM_VAR = 'item'

/** Bước làm thật ra bên ngoài: hỏi xác nhận khi thử, báo INTERRUPTED khi khôi phục. */
const SIDE_EFFECT_KINDS: ReadonlySet<string> = new Set(['bot.task', 'wait.approval', 'wait.email', 'table.write', 'send.message'])
/** `connector.call` có tác dụng khi không phải đọc (thiếu `opKind` coi là có). Các loại khác theo bảng cố định. */
export function sideEffectOf(s: Pick<Step, 'kind' | 'config'>): boolean {
  if (s.kind === 'connector.call') {
    const c = s.config as { opKind?: unknown } | null
    return !(c && typeof c === 'object' && c.opKind === 'read')
  }
  return SIDE_EFFECT_KINDS.has(s.kind)
}

/** Cổng của Chờ duyệt tính là cho đi tiếp (R3): lựa chọn đánh dấu allow; không lựa chọn nào đánh dấu thì là `approve`. */
export function allowPorts(choices: ReadonlyArray<{ key: string; name?: string; allow?: boolean }>): string[] {
  const marked = choices.filter((c) => c.allow === true).map((c) => c.key)
  return marked.length ? marked : choices.filter((c) => c.key === 'approve' && c.allow !== false).map((c) => c.key)
}

/** Cổng mà Chờ duyệt đi khi hết hạn (khớp bước): `reject` nếu có, không thì lựa chọn cuối. */
export const expiryPort = (choices: ReadonlyArray<{ key: string }>): string => (choices.some((c) => c.key === 'reject') ? 'reject' : (choices[choices.length - 1]?.key ?? ''))

/** Cổng tính là đã duyệt: cổng cho phép trừ cổng hết hạn (hết hạn không bao giờ là duyệt, kể cả đánh dấu allow). */
export function gatePorts(choices: ReadonlyArray<{ key: string; name?: string; allow?: boolean }>): string[] {
  const exp = expiryPort(choices)
  return allowPorts(choices).filter((k) => k !== exp)
}

/** Thử lại tự động: 30 giây, 2 phút, 10 phút (tối đa 3 lần, chỉ lần chạy thật). */
export const RETRY_DELAYS_MS = [30_000, 120_000, 600_000] as const
/** Trần độ dài một lá chuỗi của MẪU `args` (connector.call), chỉ kiểm ở configIssue: giá trị đã giải biến lúc chạy không bị cắt ở đây. */
export const ARG_LEAF_MAX = 10_000
function leafTooLong(v: unknown, depth = 0): boolean {
  if (typeof v === 'string') return v.length > ARG_LEAF_MAX
  if (depth > 12) return true
  if (Array.isArray(v)) return v.some((x) => leafTooLong(x, depth + 1))
  if (v && typeof v === 'object') return Object.values(v).some((x) => leafTooLong(x, depth + 1))
  return false
}
export const canRetry = (k: StepKind): boolean => ['table.read', 'ai.classify', 'connector.call', 'send.message', 'table.write'].includes(k)

// Lịch của kích hoạt: khớp biến thể `schedule` của `Trigger` trong packages/db/src/schedule.ts (contracts không import @aris/db).
export const ScheduleTriggerZ = z.object({
  kind: z.literal('schedule'),
  every: z.enum(['hour', 'day', 'weekday', 'week', 'month', 'minutes', 'cron']),
  at: z.string().optional(),
  weekday: z.number().int().optional(),
  day: z.number().int().optional(),
  minutes: z.number().int().optional(),
  cron: z.string().optional(),
})

export const StepIdZ = z.string().regex(/^s_[a-z0-9]{8}$/)
// Mã con (case, nhãn, lựa chọn, trường): dùng làm tên cổng và khoá đầu ra.
export const KeyZ = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/)
export const FieldZ = z.object({
  key: KeyZ, name: z.string().min(1).max(40), type: z.enum(['text', 'number', 'choice', 'bool']),
  choices: z.array(z.string().min(1).max(40)).max(20).optional(), description: z.string().max(200).default(''), required: z.boolean().default(true),
})
export const FormFieldZ = z.object({
  key: KeyZ, label: z.string().min(1).max(80), type: z.enum(['text', 'long', 'number', 'email', 'choice']),
  choices: z.array(z.string().min(1).max(80)).max(30).optional(), required: z.boolean().default(false),
})
export const ConditionZ = z.object({
  left: z.string().max(500), op: z.enum(['eq', 'ne', 'contains', 'gt', 'lt', 'empty', 'not_empty']), right: z.string().max(500).default(''),
})

export const ViaZ = z.discriminatedUnion('kind', [z.object({ kind: z.literal('mine') }), z.object({ kind: z.literal('shared'), connectionId: z.string() })])
/** NC25: mục đồng ý từ hộp đồng ý: (khoá, chữ ký) của thao tác ghi. Chuỗi trơn là khoá của web cũ (thiếu chữ ký nên không phủ thao tác nào, máy chủ trả NEED_CONSENT). */
export const ConsentGivenZ = z.array(z.union([z.string().max(100), z.object({ key: z.string().max(100), sig: z.string().max(100) })])).max(100)

export const STEP_CONFIG = {
  'trigger.manual': z.object({ fields: z.array(FieldZ).max(20).default([]) }),
  /** NC25: workflow Được gọi, chỉ workflow khác, bot hay App gọi vào. Mã trường không được là `item`/`index` (đã dành cho dòng lặp). */
  'trigger.call': z.object({ fields: z.array(FieldZ).max(20).default([]) }),
  'trigger.schedule': z.object({ schedule: ScheduleTriggerZ, timezone: z.string() }),
  'trigger.webhook': z.object({}),
  /** NC25b: `on` chọn dòng mới, dòng sửa hay cả hai; `watch` (mã cột) chỉ áp cho dòng sửa, trống là mọi cột. */
  'trigger.table_row': z.object({
    tableId: z.string(), filters: z.array(FilterZ).max(20).default([]),
    on: z.enum(['created', 'updated', 'both']).default('created'), watch: z.array(z.string()).max(100).default([]),
  }),
  'trigger.channel': z.object({
    channelId: z.string(), roomId: z.string().nullable().default(null),
    match: z.object({ mode: z.enum(['any', 'keywords', 'regex']), value: z.string().max(300).default('') }),
    guestsOnly: z.boolean().default(true),
  }),
  /** NC25b: thư tới Gmail của người bật. Mỗi điều kiện là "chứa" (không phân biệt hoa thường); phải có ít nhất một (configIssue). */
  'trigger.email': z.object({ from: z.string().max(200).default(''), subject: z.string().max(200).default(''), label: z.string().max(100).default('') }),
  'trigger.form': z.object({
    title: z.string().min(1).max(120), intro: z.string().max(1000).default(''), fields: z.array(FormFieldZ).min(1).max(30),
    thanks: z.string().max(500).default('Cảm ơn anh/chị, đã nhận thông tin.'),
  }),
  'bot.task': z.object({
    botId: z.string(), instruction: z.string().min(1).max(8000), fields: z.array(FieldZ).max(20).default([]),
    timeoutMin: z.number().int().min(1).max(1440).default(60),
  }),
  'logic.if': z.object({ mode: z.enum(['all', 'any']).default('all'), conditions: z.array(ConditionZ).min(1).max(10) }),
  'logic.switch': z.object({ value: z.string().max(500), cases: z.array(z.object({ key: KeyZ, equals: z.string().max(200) })).min(1).max(20) }),
  'ai.classify': z.object({
    text: z.string().min(1).max(8000),
    labels: z.array(z.object({ key: KeyZ, name: z.string().min(1).max(40), description: z.string().max(300).default('') })).min(2).max(12),
    minConfidence: z.number().min(0).max(1).default(0.7),
  }),
  'wait.approval': z.object({
    approvers: z.array(z.string()).min(1).max(20), proposal: z.string().min(1).max(4000),
    choices: z.array(z.object({ key: KeyZ, name: z.string().min(1).max(40), allow: z.boolean().optional() })).min(1).max(6)
      .default([{ key: 'approve', name: 'Duyệt' }, { key: 'reject', name: 'Từ chối' }]),
    hours: z.number().int().min(1).max(720).default(72),
    /** NC25 duyệt cả lô: biến trỏ tới danh sách (tối đa 100 dòng) và tối đa 6 cột hiện trên thẻ (`path` là đường dẫn trong từng dòng). */
    list: z.string().max(500).optional(),
    columns: z.array(z.object({ label: z.string().max(40), path: z.string().max(200) })).max(6).optional(),
  }),
  'wait.delay': z.discriminatedUnion('mode', [
    z.object({ mode: z.literal('for'), minutes: z.number().int().min(1).max(43_200) }),
    z.object({ mode: z.literal('until'), at: z.string() /* ISO hoặc biến */ }),
  ]),
  'wait.link': z.object({ hours: z.number().int().min(1).max(720).default(72) }),
  'wait.email': z.object({
    to: z.string().min(1).max(300), subject: z.string().min(1).max(200), body: z.string().min(1).max(10_000),
    hours: z.number().int().min(1).max(720).default(72),
  }),
  'table.write': z.object({
    tableId: z.string(), mode: z.enum(['add', 'update_by_id', 'update_by_match']), rowId: z.string().max(200).optional(),
    match: z.object({ columnId: z.string(), value: z.string().max(500) }).optional(),
    values: z.record(z.string(), z.string().max(10_000)),
  }),
  'table.read': z.object({
    tableId: z.string(), match: z.enum(['all', 'any']).default('all'), filters: z.array(FilterZ).max(20).default([]),
    sort: z.array(SortZ).max(3).default([]), limit: z.number().int().min(1).max(100).default(20), columns: z.array(z.string()).max(100).default([]),
  }),
  'data.transform': z.object({
    fields: z.array(z.object({ key: KeyZ, name: z.string().min(1).max(40), formula: z.string().min(1).max(2000) })).min(1).max(30),
  }),
  'connector.call': z.object({
    connectorId: z.string(), via: ViaZ, op: z.string().min(1).max(200).regex(/^[^@\s]+$/),
    opKind: z.enum(['read', 'write']), args: z.record(z.string(), z.unknown()).default({}),
  }),
  'send.message': z.discriminatedUnion('to', [
    z.object({ to: z.literal('member'), userIds: z.array(z.string()).min(1).max(20), text: z.string().min(1).max(4000) }),
    z.object({ to: z.literal('channel'), channelId: z.string(), threadId: z.string(), text: z.string().min(1).max(4000) }),
    z.object({ to: z.literal('reply'), text: z.string().min(1).max(4000) }),
    z.object({ to: z.literal('email'), address: z.string().min(1).max(300), subject: z.string().min(1).max(200), text: z.string().min(1).max(10_000) }),
  ]),
  // NC25a: workflow con, lặp, song song.
  'flow.call': z.object({ workflowId: z.string(), inputs: z.record(KeyZ, z.string().max(10_000)) }),
  'flow.each': z.object({
    list: z.string().min(1).max(500), workflowId: z.string(), inputs: z.record(KeyZ, z.string().max(10_000)),
    parallel: z.number().int().min(1).max(5).default(1), onError: z.enum(['continue', 'stop']).default('continue'), maxItems: z.number().int().min(1).max(100).default(100),
  }),
  'flow.parallel': z.object({ branches: z.array(z.object({ key: KeyZ, name: z.string().min(1).max(40) })).min(2).max(5) }),
  'flow.join': z.object({ parallelId: StepIdZ }),
  'flow.return': z.object({ fields: z.array(z.object({ key: KeyZ, name: z.string().min(1).max(40), value: z.string().max(10_000) })).max(20).default([]) }),
} satisfies Record<StepKind, z.ZodType>

/** So tên: bỏ khoảng trắng đầu cuối, NFC, không phân biệt hoa thường. */
export const foldName = (n: string) => n.trim().normalize('NFC').toLowerCase()
/** Hai tên dành riêng từ NC19: StepZ từ chối. Đồ cũ có thể có bước tên `Phần tử` hay `item`, nên hai tên NC25 chỉ bị `validateGraph` báo, không đặt trong StepZ. */
const LEGACY_RESERVED_NAMES = ['Lần chạy', 'run']
export const RESERVED_STEP_NAMES = [...LEGACY_RESERVED_NAMES, ITEM_ALIAS, ITEM_VAR]
/** Hai tên của biến lần chạy (`{{Lần chạy.…}}`, `{{run.…}}`). */
export const RUN_NAMES: readonly string[] = LEGACY_RESERVED_NAMES
export const StepZ = z.object({
  id: StepIdZ, kind: z.enum(STEP_KINDS),
  name: z.string().trim().min(1).max(60).regex(/^[^.{}]+$/)
    .refine((n) => !LEGACY_RESERVED_NAMES.some((r) => foldName(r) === foldName(n)), { message: "Tên 'Lần chạy' và 'run' dành riêng cho biến của lần chạy, hãy đặt tên khác" }),
  config: z.unknown(), pos: z.object({ x: z.number(), y: z.number() }),
  /** Thử lại tự động khi lỗi tạm thời (chỉ loại bước `canRetry`). */
  retry: z.boolean().optional(),
})
export const EdgeZ = z.object({ from: StepIdZ, port: z.string().min(1).max(40), to: StepIdZ })
export const GraphZ = z.object({ steps: z.array(StepZ).max(60), edges: z.array(EdgeZ).max(200) })
  .refine((g) => new Set(g.steps.map((x) => x.id)).size === g.steps.length, { message: 'Có hai bước trùng mã' })
export type Step = z.infer<typeof StepZ>
export type Edge = z.infer<typeof EdgeZ>
export type Graph = z.infer<typeof GraphZ>
export type TriggerChannelConfig = z.infer<(typeof STEP_CONFIG)['trigger.channel']>
export type TriggerEmailConfig = z.infer<(typeof STEP_CONFIG)['trigger.email']>
/**
 * NC25b: làm sạch một điều kiện của Email tới trước khi ghép vào câu tìm Gmail: bỏ ký tự vô hình và định dạng (Cf: ZWSP, U+2060, gạch nối mềm,
 * LRM/RLM, BOM), ký tự điều khiển (Cc: C0, DEL, C1, NEL), ngoặc kép, gạch chéo, ngoặc, dấu hai chấm (toán tử `x:`), OR/AND, dấu -+~ đầu từ,
 * và từ không có chữ hay số (như `|`); gộp khoảng trắng. Dùng chung cho form, kiểm đồ (configIssue) và runtime: làm sạch ra rỗng là chưa đặt.
 */
export function cleanMailTerm(v: string | null | undefined): string {
  return (v ?? '').replace(/\p{Cf}/gu, '').replace(/[\p{Cc}"\\(){}[\]:]/gu, ' ').split(/\s+/).map((w) => w.replace(/^[-+~]+/, ''))
    .filter((w) => /[\p{L}\p{N}]/u.test(w) && w !== 'OR' && w !== 'AND').join(' ').trim()
}
/** Điều kiện đã điền mà làm sạch ra rỗng (chỉ gồm ký tự không dùng được): tên ô đầu tiên như vậy, không có thì null. */
export function mailTermUnusable(c: { from?: string; subject?: string; label?: string }): string | null {
  for (const [name, v] of [['Người gửi', c.from], ['Tiêu đề', c.subject], ['Nhãn', c.label]] as const) if ((v ?? '').trim() && !cleanMailTerm(v)) return name
  return null
}

export const FIXED_PORTS = {
  next: 'Tiếp', done: 'Xong', error: 'Lỗi', true: 'Đúng', false: 'Sai', other: 'Khác', unsure: 'Không chắc',
  clicked: 'Đã bấm', expired: 'Hết hạn', replied: 'Có trả lời',
  found: 'Thấy', not_found: 'Không thấy', has_errors: 'Có lỗi',
} as const

const fixed = (...ks: Array<keyof typeof FIXED_PORTS>) => ks.map((key) => ({ key, label: FIXED_PORTS[key] }))

/** Cổng ra theo loại; cổng động lấy `key` của case/nhãn/lựa chọn. Trả [] khi config sai HOẶC khi bước không có cổng (flow.return): dùng `portsKnown` để phân biệt. */
export function portsOf(step: Pick<Step, 'kind' | 'config'>): Array<{ key: string; label: string }> {
  const kind = step.kind as StepKind
  const schema = (STEP_CONFIG as Record<string, z.ZodType | undefined>)[kind]
  if (!schema) return []
  const parsed = schema.safeParse(step.config)
  if (!parsed.success) return []
  const c = parsed.data as Record<string, unknown>
  switch (kind) {
    case 'bot.task': case 'table.write': case 'send.message': case 'data.transform': case 'connector.call': return fixed('done', 'error')
    case 'table.read': return fixed('found', 'not_found', 'error')
    case 'logic.if': return fixed('true', 'false')
    case 'logic.switch': return [...(c.cases as Array<{ key: string; equals: string }>).map((x) => ({ key: x.key, label: x.key })), ...fixed('other')]
    case 'ai.classify': return [...(c.labels as Array<{ key: string; name: string }>).map((x) => ({ key: x.key, label: x.name })), ...fixed('other', 'unsure')]
    case 'wait.approval': return (c.choices as Array<{ key: string; name: string }>).map((x) => ({ key: x.key, label: x.name }))
    case 'wait.delay': return fixed('next')
    case 'wait.link': return fixed('clicked', 'expired')
    case 'wait.email': return fixed('replied', 'expired')
    case 'flow.call': return fixed('done', 'error')
    case 'flow.each': return fixed('done', 'has_errors', 'error')
    case 'flow.parallel': return [...(c.branches as Array<{ key: string; name: string }>).map((x) => ({ key: x.key, label: x.name })), ...fixed('error')]
    case 'flow.join': return fixed('next')
    case 'flow.return': return []
    default: return fixed('next') // trigger.*
  }
}

/** Biết cổng của bước không: loại có trong bảng và config parse được. `flow.return` biết và không có cổng nào; config sai thì không biết (khác với portsOf, trả [] cho cả hai). */
export function portsKnown(step: Pick<Step, 'kind' | 'config'>): boolean {
  const schema = (STEP_CONFIG as Record<string, z.ZodType | undefined>)[step.kind]
  return !!schema && schema.safeParse(step.config).success
}

/** Bước có cổng `error` thì lỗi đi cổng đó nếu đã nối. */
export const hasErrorPort = (k: StepKind) => ['bot.task', 'table.write', 'send.message', 'table.read', 'data.transform', 'connector.call', 'flow.call', 'flow.each', 'flow.parallel'].includes(k)

// Biến lưu dạng {{s_xxxxxxxx.a.b}} hoặc {{run.resume_link}} / {{run.id}}; hiện dạng {{Tên bước.a.b}} / {{Lần chạy.resume_link}}.
export const RUN_VARS = ['resume_link', 'id'] as const
export { varsIn, type VarRef }

const RUN_LABEL = 'Lần chạy'
const rewrite = (text: string, head: (h: string) => string | undefined) =>
  replaceVars(text, (all, h, rest) => {
    const r = head(h)
    return r === undefined ? all : `{{${r}${rest}}}`
  })

/** `inEach`: văn bản nằm trong bước Lặp, nên `{{Phần tử.…}}` là biến phần tử (nếu đồ có bước thật tên `Phần tử` thì bước thật thắng). */
export function namesToIds(graph: Graph, text: string, inEach = false): string {
  return rewrite(text, (h) => {
    if (h.normalize('NFC') === RUN_LABEL.normalize('NFC')) return 'run'
    const real = graph.steps.find((s) => s.name.trim().normalize('NFC') === h.normalize('NFC'))?.id
    if (real) return real
    return inEach && foldName(h) === foldName(ITEM_ALIAS) ? ITEM_VAR : undefined
  })
}
export function idsToNames(graph: Graph, text: string, inEach = false): string {
  // Có bước thật tên `Phần tử` thì namesToIds sẽ cho bước thật thắng: giữ `{{item.…}}` để khứ hồi không đổi nghĩa.
  const shadowed = graph.steps.some((s) => s.name.trim().normalize('NFC') === ITEM_ALIAS.normalize('NFC'))
  return rewrite(text, (h) => (h === 'run' ? RUN_LABEL : h === ITEM_VAR ? (inEach && !shadowed ? ITEM_ALIAS : undefined) : graph.steps.find((s) => s.id === h)?.name))
}

/** Duyệt mọi ô chữ có biến của config: trả danh sách và cho phép thay. */
function walkTemplates(step: Pick<Step, 'kind' | 'config'>, fn: (t: string) => string): unknown {
  const c = step.config as Record<string, unknown> | null
  if (!c || typeof c !== 'object') return step.config
  const str = (v: unknown) => (typeof v === 'string' ? fn(v) : v)
  const strMap = (v: unknown): unknown => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, str(x)])) : v)
  switch (step.kind as StepKind) {
    case 'bot.task': return { ...c, instruction: str(c.instruction) }
    case 'logic.if': return { ...c, conditions: Array.isArray(c.conditions) ? c.conditions.map((x: Record<string, unknown>) => ({ ...x, left: str(x.left), right: str(x.right) })) : c.conditions }
    case 'logic.switch': return { ...c, value: str(c.value), cases: Array.isArray(c.cases) ? c.cases.map((x: Record<string, unknown>) => ({ ...x, equals: str(x.equals) })) : c.cases }
    case 'ai.classify': return { ...c, text: str(c.text) }
    case 'wait.approval': return { ...c, proposal: str(c.proposal), ...(typeof c.list === 'string' ? { list: str(c.list) } : {}) }
    case 'flow.call': return { ...c, inputs: strMap(c.inputs) }
    case 'flow.each': return { ...c, list: str(c.list), inputs: strMap(c.inputs) }
    case 'flow.return': return { ...c, fields: Array.isArray(c.fields) ? c.fields.map((x: Record<string, unknown>) => (x && typeof x === 'object' ? { ...x, value: str(x.value) } : x)) : c.fields }
    case 'wait.delay': return c.mode === 'until' ? { ...c, at: str(c.at) } : c
    case 'wait.email': return { ...c, to: str(c.to), subject: str(c.subject), body: str(c.body) }
    case 'table.write': {
      const m = c.match as Record<string, unknown> | undefined
      const v = c.values as Record<string, unknown> | undefined
      return {
        ...c,
        ...(c.rowId !== undefined ? { rowId: str(c.rowId) } : {}),
        ...(m && typeof m === 'object' ? { match: { ...m, value: str(m.value) } } : {}),
        ...(v && typeof v === 'object' ? { values: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, str(x)])) } : {}),
      }
    }
    case 'send.message':
      switch (c.to) {
        case 'member': case 'reply': return { ...c, text: str(c.text) }
        case 'channel': return { ...c, threadId: str(c.threadId), text: str(c.text) }
        case 'email': return { ...c, address: str(c.address), subject: str(c.subject), text: str(c.text) }
        default: return c
      }
    case 'table.read': {
      const fl = c.filters
      const val = (v: unknown): unknown => (Array.isArray(v) ? v.map(str) : str(v))
      return { ...c, filters: Array.isArray(fl) ? fl.map((x: Record<string, unknown>) => (x && typeof x === 'object' ? { ...x, ...('value' in x ? { value: val(x.value) } : {}) } : x)) : fl }
    }
    case 'connector.call': {
      const leaf = (v: unknown): unknown => {
        if (typeof v === 'string') return fn(v)
        if (Array.isArray(v)) return v.map(leaf)
        if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, leaf(x)]))
        return v
      }
      return c.args && typeof c.args === 'object' ? { ...c, args: leaf(c.args) } : c
    }
    case 'data.transform':
      return { ...c, fields: Array.isArray(c.fields) ? c.fields.map((x: Record<string, unknown>) => (x && typeof x === 'object' ? { ...x, formula: str(x.formula) } : x)) : c.fields }
    default: return c
  }
}

const nodeVars = (n: Node, out: VarRef[]): void => {
  if (n.t === 'var') out.push(n.ref)
  else if (n.t === 'un') nodeVars(n.a, out)
  else if (n.t === 'bin') { nodeVars(n.a, out); nodeVars(n.b, out) }
  else if (n.t === 'call') for (const a of n.args) nodeVars(a, out)
}

/** Biến một bước dùng. Tính toán: lấy từ cây công thức (biến trong chữ nháy chỉ là chữ); công thức sai cú pháp thì quét thô. */
export function varsOfStep(step: Pick<Step, 'kind' | 'config'>): VarRef[] {
  const out: VarRef[] = []
  if (step.kind !== 'data.transform') { for (const t of templatesOf(step)) out.push(...varsIn(t)); return out }
  const fields = (step.config as { fields?: Array<{ formula?: unknown }> } | null)?.fields
  for (const f of Array.isArray(fields) ? fields : []) {
    if (typeof f?.formula !== 'string') continue
    try { nodeVars(parseFormula(f.formula), out) } catch { out.push(...varsIn(f.formula)) }
  }
  return out
}

/** Các ô chữ có biến của một bước (để kiểm và để đổi tên ↔ mã cả đồ). */
export function templatesOf(step: Pick<Step, 'kind' | 'config'>): string[] {
  const out: string[] = []
  walkTemplates(step, (t) => { out.push(t); return t })
  return out
}

/** Trả bước mới, các ô chữ đã qua f. */
export function mapTemplates(step: Step, f: (t: string) => string): Step {
  return { ...step, config: walkTemplates(step, f) }
}

export function graphNamesToIds(g: Graph): Graph {
  return { ...g, steps: g.steps.map((s) => mapTemplates(s, (t) => namesToIds(g, t, s.kind === 'flow.each'))) }
}
export function graphIdsToNames(g: Graph): Graph {
  return { ...g, steps: g.steps.map((s) => mapTemplates(s, (t) => idsToNames(g, t, s.kind === 'flow.each'))) }
}

export const newStepId = (): string => {
  const a = 'abcdefghijklmnopqrstuvwxyz0123456789'
  const b = new Uint8Array(8)
  globalThis.crypto.getRandomValues(b)
  return `s_${Array.from(b, (n) => a[n % a.length]).join('')}`
}

// ---------- Kiểm đồ ----------

export type GraphIssueCode = 'MULTIPLE_TRIGGERS' | 'MISSING_TRIGGER' | 'PORT_DOUBLE_LINKED' | 'UNKNOWN_PORT' | 'HAS_CYCLE' | 'UNREACHABLE' | 'MISSING_CONFIG' | 'MISSING_APPROVAL' | 'VAR_MISPLACED' | 'DUPLICATE_NAME' | 'TOO_MANY_STEPS' | 'BRANCH_INVALID' | 'CHILD_INVALID'
export interface GraphIssue { code: GraphIssueCode; stepId: string | null; message: string }

export const triggerOf = (g: Graph): Step | null => g.steps.find((s) => isTriggerKind(s.kind)) ?? null
export const nextStep = (g: Graph, from: string, port: string): Step | null => {
  const e = g.edges.find((x) => x.from === from && x.port === port)
  return e ? (g.steps.find((s) => s.id === e.to) ?? null) : null
}

export { alwaysBefore, regionOf, regionsOf, reachableFrom, virtualEdgesOf } from './workflow-graph.ts'

/** Lựa chọn của trường biểu mẫu, chuẩn hoá giống giá trị gửi lên (xuống dòng thành dấu cách, bỏ ký tự điều khiển, cắt khoảng trắng đầu cuối), bỏ mục trống và mục trùng. Dùng cả khi vẽ form và khi so. */
export const normChoices = (choices: readonly string[] | undefined): string[] =>
  [...new Set((choices ?? []).map((x) => x.replace(/\r\n?|\n/g, ' ').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim()).filter(Boolean))]

const blank = (v: unknown) => typeof v !== 'string' || v.trim() === ''

/** Các ô bắt buộc (nhãn, giá trị) của một bước đã qua schema: rỗng sau trim là thiếu. */
function requiredOf(kind: StepKind, c: Record<string, any>): Array<[string, unknown]> {
  switch (kind) {
    case 'trigger.manual': case 'trigger.call': return (c.fields as Array<{ name: string }>).map((f) => ['tên trường', f.name])
    case 'flow.call': return [['workflow được gọi', c.workflowId]]
    case 'flow.each': return [['danh sách cần lặp', c.list], ['workflow được gọi', c.workflowId]]
    case 'flow.parallel': return (c.branches as Array<{ name: string }>).map((b): [string, unknown] => ['tên nhánh', b.name])
    case 'flow.return': return (c.fields as Array<{ name: string }>).map((f): [string, unknown] => ['tên trường', f.name])
    case 'trigger.schedule': return [['múi giờ', c.timezone]]
    case 'trigger.table_row': return [['bảng', c.tableId]]
    case 'trigger.channel': return [['kênh', c.channelId]]
    case 'trigger.form': return [['tiêu đề biểu mẫu', c.title], ...(c.fields as Array<{ label: string }>).map((f): [string, unknown] => ['nhãn trường', f.label])]
    case 'bot.task': return [['bot', c.botId], ['chỉ dẫn cho bot', c.instruction], ...(c.fields as Array<{ name: string }>).map((f): [string, unknown] => ['tên trường', f.name])]
    case 'logic.if': return (c.conditions as Array<{ left: string }>).map((x) => ['giá trị so sánh', x.left])
    case 'logic.switch': return [['giá trị cần xét', c.value]]
    case 'ai.classify': return [['nội dung cần phân loại', c.text], ...(c.labels as Array<{ name: string }>).map((l): [string, unknown] => ['tên nhãn', l.name])]
    case 'wait.approval': return [['nội dung đề xuất', c.proposal], ...(c.approvers as string[]).map((a): [string, unknown] => ['người duyệt', a]), ...(c.choices as Array<{ name: string }>).map((x): [string, unknown] => ['tên lựa chọn', x.name])]
    case 'wait.delay': return c.mode === 'until' ? [['thời điểm', c.at]] : []
    case 'wait.email': return [['người nhận', c.to], ['tiêu đề thư', c.subject], ['nội dung thư', c.body]]
    case 'table.write': return [
      ['bảng', c.tableId],
      ...(c.mode === 'update_by_id' ? [['dòng cần sửa', c.rowId] as [string, unknown]] : []),
      ...(c.mode === 'update_by_match' ? [['cột đối chiếu', c.match?.columnId] as [string, unknown], ['giá trị đối chiếu', c.match?.value] as [string, unknown]] : []),
    ]
    case 'table.read': return [['bảng', c.tableId]]
    case 'data.transform': return (c.fields as Array<{ name: string; formula: string }>).flatMap((f): Array<[string, unknown]> => [['tên trường', f.name], ['công thức', f.formula]])
    case 'connector.call': return [['kết nối', c.connectorId], ['thao tác', c.op], ...(c.via?.kind === 'shared' ? [['kết nối', c.via.connectionId] as [string, unknown]] : [])]
    case 'send.message':
      switch (c.to) {
        case 'member': return [['nội dung tin', c.text], ...(c.userIds as string[]).map((u): [string, unknown] => ['người nhận', u])]
        case 'channel': return [['kênh', c.channelId], ['luồng', c.threadId], ['nội dung tin', c.text]]
        case 'reply': return [['nội dung tin', c.text]]
        default: return [['địa chỉ email', c.address], ['tiêu đề thư', c.subject], ['nội dung thư', c.text]]
      }
    default: return []
  }
}

/** Lời báo thiếu/sai cấu hình của một bước (null khi đủ). Web dùng cho chấm cảnh báo trên thẻ. */
export function configIssue(s: Step): string | null {
  const schema = (STEP_CONFIG as Record<string, z.ZodType | undefined>)[s.kind]
  if (!schema) return null
  const q = `Bước '${s.name}'`
  const r = schema.safeParse(s.config)
  if (!r.success) {
    const bad = (k: string) => r.error.issues.some((i) => i.path[0] === k)
    if (s.kind === 'wait.approval' && bad('approvers')) return `${q} thiếu người duyệt`
    if (s.kind === 'wait.approval' && bad('proposal')) return `${q} thiếu nội dung đề xuất`
    if (s.kind === 'bot.task' && bad('botId')) return `${q} chưa chọn bot`
    if (s.kind === 'bot.task' && bad('instruction')) return `${q} thiếu chỉ dẫn cho bot`
    if (s.kind === 'table.read' && bad('tableId')) return `${q} thiếu bảng`
    if (s.kind === 'connector.call' && (bad('connectorId') || bad('via'))) return `${q} chưa chọn kết nối`
    if (s.kind === 'connector.call' && bad('op')) return `${q} chưa chọn thao tác`
    if (s.kind === 'data.transform') {
      const is = r.error.issues
      const inField = (i: (typeof is)[number], k: string) => i.path[0] === 'fields' && typeof i.path[1] === 'number' && i.path[2] === k
      if (is.some((i) => inField(i, 'formula') && i.code === 'too_big')) return `${q} có công thức quá dài`
      if (is.some((i) => inField(i, 'key') || inField(i, 'name'))) return `${q} có mã trường hoặc tên trường không đúng`
      if (is.some((i) => inField(i, 'formula'))) return `${q} thiếu công thức`
      if (bad('fields')) return `${q} cần ít nhất một trường`
    }
    if ((s.kind === 'flow.call' || s.kind === 'flow.each') && bad('workflowId')) return `${q} chưa chọn workflow`
    if (s.kind === 'flow.call' || s.kind === 'flow.each') {
      if (r.error.issues.some((i) => i.path.length === 1 && i.path[0] === 'inputs' && i.code === 'invalid_type')) return `${q}: phần truyền vào phải là một bảng mã trường và giá trị`
      if (bad('inputs')) return r.error.issues.some((i) => i.path[0] === 'inputs' && i.code === 'too_big') ? `${q} có giá trị truyền vào dài quá 10000 ký tự` : `${q} có mã trường truyền vào không đúng (chữ thường, số, gạch dưới, bắt đầu bằng chữ)`
    }
    if (s.kind === 'flow.each') {
      if (r.error.issues.some((i) => i.path[0] === 'list' && i.code === 'too_big')) return `${q} có ô danh sách dài quá 500 ký tự`
      if (bad('list')) return `${q} thiếu danh sách cần lặp`
      if (bad('parallel')) return `${q} chỉ chạy cùng lúc từ 1 đến 5 phần tử`
      if (bad('maxItems')) return `${q} số phần tử lặp tối đa chỉ từ 1 đến 100`
    }
    if (s.kind === 'flow.parallel' && bad('branches')) {
      const is = r.error.issues.filter((i) => i.path[0] === 'branches')
      if (is.some((i) => i.path.length === 1 && i.code === 'too_big')) return `${q} chỉ có tối đa 5 nhánh`
      if (is.some((i) => i.path[2] === 'key')) return `${q} có mã nhánh không đúng (chữ thường, số, gạch dưới, bắt đầu bằng chữ)`
      if (is.some((i) => i.path[2] === 'name' && i.code === 'too_big')) return `${q} có tên nhánh dài quá 40 ký tự`
      if (is.some((i) => i.path[2] === 'name')) return `${q} thiếu tên nhánh`
      return `${q} cần ít nhất hai nhánh`
    }
    if (s.kind === 'flow.return' && bad('fields')) {
      const is = r.error.issues.filter((i) => i.path[0] === 'fields')
      if (is.some((i) => i.path.length === 1 && i.code === 'invalid_type')) return `${q}: danh sách trường trả về không đúng dạng`
      if (is.some((i) => i.path.length === 1)) return `${q} chỉ trả tối đa 20 trường`
      if (is.some((i) => i.path[2] === 'key')) return `${q} có mã trường không đúng (chữ thường, số, gạch dưới, bắt đầu bằng chữ)`
      if (is.some((i) => i.path[2] === 'name')) return `${q} thiếu tên trường hoặc tên dài quá 40 ký tự`
      return `${q} có giá trị trường dài quá 10000 ký tự`
    }
    if (s.kind === 'flow.join' && bad('parallelId')) return `${q} chưa chọn bước Song song`
    if (s.kind === 'trigger.email') return bad('label') ? `${q} có nhãn dài quá 100 ký tự` : `${q} có điều kiện người gửi hoặc tiêu đề dài quá 200 ký tự`
    if (s.kind === 'logic.if' && bad('conditions')) return `${q} thiếu điều kiện`
    if (s.kind === 'logic.switch' && bad('cases')) return `${q} thiếu nhánh`
    if (s.kind === 'ai.classify' && bad('labels')) return `${q} cần ít nhất hai nhãn`
    if (s.kind === 'ai.classify' && bad('text')) return `${q} thiếu nội dung cần phân loại`
    if (s.kind === 'trigger.form' && r.error.issues.some((i) => i.path[0] === 'fields' && i.path.includes('choices'))) return `${q} có lựa chọn bị trống trong một trường lựa chọn, hãy điền hoặc xoá mục trống`
    return `${q} chưa điền đủ cấu hình`
  }
  const c = r.data as Record<string, unknown>
  if (s.kind === 'connector.call') {
    if (leafTooLong(c.args)) return `${q} có tham số dài quá ${ARG_LEAF_MAX} ký tự`
    const hasVarKey = (v: unknown): boolean => Array.isArray(v) ? v.some(hasVarKey)
      : v && typeof v === 'object' ? Object.entries(v).some(([k, x]) => k.includes('{{') || hasVarKey(x)) : false
    const via = c.via as { kind: string; connectionId?: string }
    if (String(c.connectorId).includes('{{') || String(via.connectionId ?? '').includes('{{')) return `${q} có biến trong mã kết nối, chỉ giá trị tham số mới dùng được biến`
    if (String(c.op).includes('{{') || hasVarKey(c.args)) return `${q} có biến trong tên thao tác hoặc tên tham số, chỉ giá trị tham số mới dùng được biến`
  }
  if (s.kind === 'wait.approval' && (c.approvers as string[]).every((a) => blank(a))) return `${q} thiếu người duyệt`
  if (s.kind === 'trigger.table_row' && (c.watch as string[]).some((w) => blank(w))) return `${q} có mã cột theo dõi trống`
  if (s.kind === 'table.read' || s.kind === 'trigger.table_row') {
    // Phép cần giá trị mà giá trị rỗng: chạy sẽ báo INVALID_VALUE, nên báo ngay khi xuất bản.
    const empty = (v: unknown): boolean => (Array.isArray(v) ? v.length === 0 || v.every(empty) : v === undefined || v === null || (typeof v === 'string' && v.trim() === ''))
    for (const f of (c.filters ?? []) as Array<{ op: string; value?: unknown }>) {
      if (f.op !== 'empty' && f.op !== 'not_empty' && empty(f.value)) return `${q} có bộ lọc chưa điền giá trị`
    }
  }
  for (const [label, v] of requiredOf(s.kind as StepKind, c)) if (blank(v)) return `${q} thiếu ${label}`
  if (s.kind === 'trigger.email') {
    const e = c as { from: string; subject: string; label: string }
    if (!cleanMailTerm(e.from) && !cleanMailTerm(e.subject) && !cleanMailTerm(e.label)) return `${q} cần ít nhất một điều kiện: người gửi, tiêu đề hoặc nhãn`
    const bad = mailTermUnusable(e)
    if (bad) return `${q}: ô ${bad} chỉ có ký tự không dùng được (ngoặc, dấu nháy, dấu hai chấm, OR…)`
  }
  if (s.kind === 'trigger.channel') {
    const m = c.match as { mode: string; value: string }
    if (m.mode !== 'any' && blank(m.value)) return `${q} thiếu ${m.mode === 'regex' ? 'biểu thức' : 'từ khoá'} khớp tin`
  }
  if (s.kind === 'trigger.schedule') {
    const sc = c.schedule as { every: string; minutes?: number; cron?: string }
    if (sc.every === 'minutes' && !(typeof sc.minutes === 'number' && sc.minutes >= 1)) return `${q} thiếu số phút giữa các lần chạy`
    if (sc.every === 'cron' && blank(sc.cron)) return `${q} thiếu biểu thức cron`
  }
  if (s.kind === 'data.transform') {
    for (const f of c.fields as Array<{ name: string; formula: string }>) {
      try { parseFormula(f.formula) } catch (e) { return `${q}, trường "${f.name}": ${e instanceof Error ? e.message : 'công thức sai'}` }
    }
  }
  if (Array.isArray(c.fields)) {
    const keys = new Set<string>()
    for (const f of c.fields as Array<{ key: string }>) {
      if (keys.has(f.key)) return `${q} có hai trường trùng mã '${f.key}', hãy đổi mã`
      if (s.kind === 'bot.task' && f.key === 'text') return `${q} không được dùng mã trường 'text' (đã dành cho tin cuối của bot), hãy đổi mã`
      if (s.kind === 'trigger.call' && (f.key === 'item' || f.key === 'index')) return `${q} không được dùng mã trường '${f.key}' (đã dành cho dòng lặp), hãy đổi mã`
      keys.add(f.key)
    }
    if (s.kind === 'trigger.form') {
      for (const f of c.fields as Array<{ label: string; type: string; choices?: string[] }>) {
        if (f.type === 'choice' && normChoices(f.choices).length === 0) return `${q} có trường lựa chọn '${f.label}' chưa có lựa chọn nào, hãy thêm ít nhất một lựa chọn`
      }
    }
  }
  const seen = new Set<string>()
  for (const p of portsOf(s)) {
    if (seen.has(p.key)) return `${q} có mã '${p.key}' bị trùng với mã khác hoặc với cổng có sẵn, hãy đổi mã`
    seen.add(p.key)
  }
  return null
}

/** Đồ đã ở dạng mã (ids). Trả [] khi hợp lệ. */
export function validateGraph(g: Graph): GraphIssue[] {
  const out: GraphIssue[] = []
  const add = (code: GraphIssueCode, stepId: string | null, message: string) => out.push({ code, stepId, message })
  const byId = new Map(g.steps.map((s) => [s.id, s]))

  if (g.steps.length > WORKFLOW_LIMITS.steps) add('TOO_MANY_STEPS', null, `Quy trình có ${g.steps.length} bước, tối đa ${WORKFLOW_LIMITS.steps} bước`)

  const triggers = g.steps.filter((s) => isTriggerKind(s.kind))
  if (triggers.length === 0) add('MISSING_TRIGGER', null, 'Quy trình chưa có bước kích hoạt')
  if (triggers.length > 1) add('MULTIPLE_TRIGGERS', triggers[1]!.id, 'Quy trình chỉ được có một bước kích hoạt')

  const seenPort = new Set<string>()
  for (const e of g.edges) {
    const from = byId.get(e.from)
    const to = byId.get(e.to)
    if (!from || !to) { add('UNKNOWN_PORT', from?.id ?? null, 'Có đường nối tới bước không tồn tại'); continue }
    if (isTriggerKind(to.kind)) { add('UNKNOWN_PORT', to.id, `Không thể nối vào bước kích hoạt '${to.name}'`); continue }
    // Bước nguồn chưa cấu hình xong thì chưa biết cổng: bỏ kiểm cổng lạ (MISSING_CONFIG sẽ báo), vẫn kiểm nối đôi.
    // portsKnown: config parse được. Bước không có cổng (Trả kết quả) có ports [] nên mọi cạnh ra từ nó là cổng lạ.
    const ports = portsOf(from)
    if (portsKnown(from) && !ports.some((p) => p.key === e.port)) { add('UNKNOWN_PORT', from.id, `Bước '${from.name}' không có cổng '${e.port}'`); continue }
    const k = `${e.from}\u0000${e.port}`
    if (seenPort.has(k)) add('PORT_DOUBLE_LINKED', from.id, `Cổng '${e.port}' của bước '${from.name}' nối tới hai nơi`)
    seenPort.add(k)
  }

  for (const s of g.steps) {
    const msg = configIssue(s)
    if (msg) add('MISSING_CONFIG', s.id, msg)
  }

  const names = new Map<string, string>()
  for (const s of g.steps) {
    const k = foldName(s.name)
    if (names.has(k)) add('DUPLICATE_NAME', s.id, `Hai bước cùng tên '${s.name.trim()}'`)
    else names.set(k, s.id)
  }

  // NC25: hai tên dành riêng mới (đồ cũ vẫn đọc được qua StepZ, nhưng khi xuất bản phải đổi tên).
  // Chỉ khi đồ có Lặp (đồ cũ không có Lặp không bị đổi nghĩa nên vẫn xuất bản được).
  const hasEach = g.steps.some((s) => s.kind === 'flow.each')
  for (const s of g.steps) {
    if (hasEach && [ITEM_ALIAS, ITEM_VAR].some((r) => foldName(r) === foldName(s.name))) add('DUPLICATE_NAME', s.id, `Tên '${s.name.trim()}' dành riêng cho biến của bước Lặp, hãy đặt tên khác`)
  }
  // Trả kết quả chỉ có nghĩa ở workflow Được gọi: đó là đầu ra của bước Gọi workflow ở cha.
  if (triggers.length === 1 && triggers[0]!.kind !== 'trigger.call') {
    for (const s of g.steps) if (s.kind === 'flow.return') add('CHILD_INVALID', s.id, `Bước '${s.name}' (Trả kết quả) chỉ đặt được trong workflow kiểu Được gọi`)
  }

  for (const i of regionsOf(g).issues) add(i.code, i.stepId, i.message)
  const { cyclic } = topoReachable(g)
  const reach = reachableFrom(g, triggers.map((t) => t.id))
  // vòng nằm ngoài vùng tới được từ kích hoạt cũng phải bắt
  const hasCycle = cyclic || hasCycleAnywhere(g)
  if (hasCycle) add('HAS_CYCLE', null, 'Quy trình có vòng lặp, các bước nối thành vòng tròn')
  if (triggers.length > 0) {
    for (const s of g.steps) if (!reach.has(s.id)) add('UNREACHABLE', s.id, `Bước '${s.name}' không có đường nối từ bước kích hoạt`)
  }

  if (!hasCycle) checkApprovals(g, byId, add)

  if (!hasCycle) {
    const dom = dominators(g)
    for (const s of g.steps) {
      const before = dom.get(s.id)
      if (!before) continue // không tới được: đã báo UNREACHABLE
      // {{item.…}} chỉ có nghĩa trong `inputs` của bước Lặp; ở `list` của chính nó phần tử chưa có.
      const listC = s.kind === 'flow.each' ? (s.config as { list?: unknown } | null)?.list : undefined
      if (typeof listC === 'string' && varsIn(listC).some((r) => r.stepId === ITEM_VAR)) add('VAR_MISPLACED', s.id, `Bước '${s.name}' dùng biến {{${ITEM_ALIAS}.…}} ở ô danh sách, nơi chưa có phần tử nào`)
      for (const v of varsOfStep(s)) {
        if (v.stepId === ITEM_VAR) {
          if (s.kind !== 'flow.each') add('VAR_MISPLACED', s.id, `Bước '${s.name}' dùng biến {{${ITEM_ALIAS}.${v.path.join('.')}}}, chỉ bước Lặp mới có biến này`)
          continue
        }
        if (v.stepId === 'run') {
          if (!(RUN_VARS as readonly string[]).includes(v.path[0] ?? '')) add('VAR_MISPLACED', s.id, `Bước '${s.name}' dùng biến {{Lần chạy.${v.path.join('.')}}} không có`)
          continue
        }
        const src = byId.get(v.stepId)
        if (!src) add('VAR_MISPLACED', s.id, `Bước '${s.name}' dùng biến của bước không tồn tại`)
        else if (!before.has(src.id)) add('VAR_MISPLACED', s.id, `Bước '${s.name}' dùng biến của bước '${src.name}' nhưng bước đó chưa chắc chạy trước`)
      }
    }
  }
  return out
}

/** Cổng của cạnh ảo từ bước trong nhánh tới đích cổng Lỗi của Song song (chỉ luật duyệt dùng). */
const BRANCH_ERROR_PORT = '__branch_error'
const EXTERNAL_KINDS: ReadonlySet<string> = new Set(['trigger.form', 'trigger.webhook', 'trigger.channel', 'trigger.table_row', 'trigger.email', 'wait.link', 'wait.email', 'table.read', 'connector.call'])
/** NC25: bước đưa dữ liệu người ngoài vào lần chạy (nguồn ngoài của MISSING_APPROVAL). */
export const isExternalKind = (k: string): boolean => EXTERNAL_KINDS.has(k)

const choicesOfApproval = (a: Step) => { const p = STEP_CONFIG['wait.approval'].safeParse(a.config); return p.success ? p.data.choices : [{ key: 'approve', name: 'Duyệt' }, { key: 'reject', name: 'Từ chối' }] }

/** Đường đi của luật duyệt trên đồ ảo (cổng không nối trong nhánh đi tới Gộp): cạnh ra/vào, cạnh nào là cửa duyệt cho bước đích, và có đường không qua cửa không. */
function approvalPaths(g: Graph, byId: Map<string, Step>) {
  const out = new Map<string, Edge[]>()
  const inn = new Map<string, Edge[]>()
  const regions = regionsOf(g).regions
  // NC25 (Task 10): cổng Lỗi của Song song lan nhiễm của nhánh lên cha, nên dữ liệu của mọi bước trong nhánh coi như tới được đích của cổng Lỗi.
  // Cạnh ảo mang cổng nội bộ (không bao giờ là cổng cho phép của thẻ), chỉ dùng cho luật duyệt.
  const errorEdges: Edge[] = []
  for (const r of regions) for (const pe of g.edges) {
    if (pe.from !== r.parallelId || pe.port !== 'error') continue
    for (const b of r.branches) for (const x of b.steps) errorEdges.push({ from: x, port: BRANCH_ERROR_PORT, to: pe.to })
  }
  for (const e of [...virtualEdgesOf(g), ...errorEdges]) {
    out.set(e.from, [...(out.get(e.from) ?? []), e]); inn.set(e.to, [...(inn.get(e.to) ?? []), e])
  }
  // Thẻ nằm trong một nhánh chỉ là cửa cho bước cùng nhánh đó; với bước ở nơi khác (nhất là sau Gộp) thì không (spec 9).
  const branchOf = new Map<string, string>()
  for (const r of regions) for (const b of r.branches) for (const x of b.steps) branchOf.set(x, `${r.parallelId}\u0000${b.key}`)
  const isGate = (e: Edge, target: string) => {
    const a = byId.get(e.from)!
    if (a.kind !== 'wait.approval' || !gatePorts(choicesOfApproval(a)).includes(e.port)) return false
    const home = branchOf.get(a.id)
    return home === undefined || home === branchOf.get(target)
  }
  /** Có đường từ `src` tới `target` không qua cửa duyệt nào. */
  const openPath = (src: string, target: string): boolean => {
    if (src === target) return false
    const seen = new Set<string>()
    const stack = [src]
    while (stack.length) {
      const n = stack.pop()!
      for (const e of out.get(n) ?? []) {
        if (isGate(e, target)) continue // thẻ duyệt đã đứng giữa, đường này an toàn
        if (e.to === target) return true
        if (!seen.has(e.to)) { seen.add(e.to); stack.push(e.to) }
      }
    }
    return false
  }
  /** Bước tới được từ `src` (kể cả nó) theo cạnh của luật duyệt. */
  const reach = (src: string): Set<string> => {
    const seen = new Set([src])
    const stack = [src]
    while (stack.length) for (const e of out.get(stack.pop()!) ?? []) if (!seen.has(e.to)) { seen.add(e.to); stack.push(e.to) }
    return seen
  }
  return { out, inn, isGate, openPath, reach }
}

/**
 * NC25 (MISSING_APPROVAL qua workflow con): các bước ghi qua kết nối tới được từ một bước trong `from` mà không qua cửa Chờ duyệt (cùng luật với kiểm đồ).
 * Dùng cho workflow con: dữ liệu ngoài của cha vào từ kích hoạt Được gọi.
 */
export function exposedWrites(g: Graph, from: string[]): Step[] {
  const byId = new Map(g.steps.map((s) => [s.id, s]))
  const { openPath } = approvalPaths(g, byId)
  return g.steps.filter((w) => w.kind === 'connector.call' && sideEffectOf(w) && from.some((f) => openPath(f, w.id)))
}

/** Thẻ duyệt gần nhất của bước `id`: đi ngược, dừng ở cạnh cổng cho phép (cửa của chính bước đó). */
function nearestGates(inn: Map<string, Edge[]>, isGate: (e: Edge, target: string) => boolean, id: string): Set<string> {
  const gates = new Set<string>()
  const seenBack = new Set<string>([id])
  const stack = [id]
  while (stack.length) {
    for (const e of inn.get(stack.pop()!) ?? []) {
      if (isGate(e, id)) { gates.add(e.from); continue }
      if (!seenBack.has(e.from)) { seenBack.add(e.from); stack.push(e.from) }
    }
  }
  return gates
}

/** NC25 (duyệt cả lô): ô danh sách của bước Lặp là đúng `{{Thẻ.items}}` của một Chờ duyệt có danh sách: trả thẻ đó, không thì null. */
export function batchCardOf(g: Graph, each: Pick<Step, 'kind' | 'config'>): Step | null {
  if (each.kind !== 'flow.each') return null
  const list = (each.config as { list?: unknown } | null)?.list
  if (typeof list !== 'string') return null
  const refs = varsIn(list)
  const r = refs[0]
  if (refs.length !== 1 || list.trim() !== r!.raw || r!.path.length !== 1 || r!.path[0] !== 'items') return null
  const card = g.steps.find((s) => s.id === r!.stepId)
  const cl = card?.kind === 'wait.approval' ? (card.config as { list?: unknown } | null)?.list : undefined
  return typeof cl === 'string' && cl.trim() ? card! : null
}

/**
 * NC25 (giấy phép): bước Gọi/Lặp `stepId` được thẻ duyệt ở đồ này phủ cho thao tác ghi của con: mọi đường từ nguồn ngoài tới bước đều qua cửa Chờ duyệt,
 * và ô nhập không dùng biến của thẻ hay của bước sau thẻ gần nhất (người duyệt phải thấy được giá trị lúc mở thẻ). Lặp: cửa phải là thẻ duyệt lô mà
 * ô danh sách là đúng `{{Thẻ.items}}` (mỗi dòng một giấy phép). `extraSources`: bước tính thêm là nguồn ngoài (Gọi/Lặp mà con mang dữ liệu ngoài về, `childTaintSources`).
 */
export function childGated(g: Graph, stepId: string, extraSources: readonly string[] = []): boolean {
  const byId = new Map(g.steps.map((s) => [s.id, s]))
  const s = byId.get(stepId)
  if (!s || (s.kind !== 'flow.call' && s.kind !== 'flow.each')) return false
  const { inn, isGate, openPath } = approvalPaths(g, byId)
  const extra = new Set(extraSources)
  if (g.steps.some((src) => (EXTERNAL_KINDS.has(src.kind) || extra.has(src.id)) && openPath(src.id, stepId))) return false
  const gates = nearestGates(inn, isGate, stepId)
  if (!gates.size) return false
  if (s.kind === 'flow.each') { const card = batchCardOf(g, s); if (!card || !gates.has(card.id)) return false }
  const after = new Set<string>(gates)
  for (const a of gates) for (const x of reachableFrom(g, [a])) after.add(x)
  const inputs = s.kind === 'flow.each' ? { ...s, config: { ...(s.config as object), list: '' } } : s
  return !varsOfStep(inputs).some((v) => v.stepId !== 'run' && v.stepId !== ITEM_VAR && after.has(v.stepId))
}

export interface GrantStep { step: Step; kind: 'write' | 'call' | 'each'; /** Lý do thẻ ở workflow gọi không khoá được tham số của bước này (bước sẽ bị chặn). */ blocked?: string }
export const GRANT_BLOCKED = {
  each: 'Bước Lặp trong workflow con không nhận giấy phép từ thẻ duyệt ở workflow gọi',
  outside: 'Có bước nhận dữ liệu từ ngoài hoặc bot trước bước này trong workflow con',
  vars: 'Tham số dùng giá trị chưa có lúc duyệt (chỉ dùng được trường của kích hoạt Được gọi)',
} as const

/**
 * NC25 (giấy phép): các bước của đồ con mà dữ liệu từ kích hoạt Được gọi tới được không qua cửa Chờ duyệt trong con, kèm việc thẻ ở workflow gọi có khoá được
 * tham số không. `write`: ghi qua kết nối; `call`: Gọi (giấy phép đi tiếp xuống cháu); `each`: Lặp (không nhận giấy phép). Bị chặn khi tham số dùng biến
 * ngoài kích hoạt (kể cả biến run, và `index` khi con là phần tử Lặp: số thứ tự chỉ biết sau khi bỏ dòng), hoặc trên đường từ kích hoạt có bước nhận dữ liệu ngoài/bot.
 */
export function grantPlan(child: Graph, o: { item?: boolean } = {}): GrantStep[] {
  const trig = triggerOf(child)
  if (!trig) return []
  const byId = new Map(child.steps.map((s) => [s.id, s]))
  const { openPath } = approvalPaths(child, byId)
  const exposed = child.steps.filter((s) => s.id !== trig.id && openPath(trig.id, s.id))
  const risky = exposed.filter((s) => EXTERNAL_KINDS.has(s.kind) || s.kind === 'bot.task')
  const out: GrantStep[] = []
  for (const s of exposed) {
    const kind = s.kind === 'connector.call' && sideEffectOf(s) ? 'write' : s.kind === 'flow.call' ? 'call' : s.kind === 'flow.each' ? 'each' : null
    if (!kind) continue
    let blocked: string | undefined
    if (kind === 'each') blocked = GRANT_BLOCKED.each
    else if (risky.some((x) => x.id !== s.id && openPath(x.id, s.id))) blocked = GRANT_BLOCKED.outside
    else if (varsOfStep(s).some((r) => r.stepId !== trig.id || (o.item && r.path[0] === 'index'))) blocked = GRANT_BLOCKED.vars
    out.push({ step: s, kind, ...(blocked ? { blocked } : {}) })
  }
  return out
}

/**
 * NC25: MISSING_APPROVAL của đồ khi coi thêm các bước `extraSources` là nguồn ngoài (bước Gọi mà workflow con mang dữ liệu ngoài về; chỉ biết khi đọc bản con ghim, nên API gọi lúc xuất bản).
 */
export function approvalIssues(g: Graph, extraSources: string[]): GraphIssue[] {
  const out: GraphIssue[] = []
  checkApprovals(g, new Map(g.steps.map((s) => [s.id, s])), (code, stepId, message) => { out.push({ code, stepId, message }) }, new Set(extraSources))
  return out
}

/** MISSING_APPROVAL (spec 6): mỗi `connector.call` ghi cần thẻ duyệt (cổng cho phép) trên mọi đường từ nguồn ngoài tới nó; args không dùng biến của bước sau thẻ gần nhất (R1). */
function checkApprovals(g: Graph, byId: Map<string, Step>, add: (c: GraphIssueCode, id: string | null, m: string) => void, extra: ReadonlySet<string> = new Set()): void {
  /** Thẻ dùng cổng hết hạn làm cổng cho phép (thiếu lựa chọn Từ chối): gợi ý sửa. */
  const expiryAsAllow = g.steps.find((a) => a.kind === 'wait.approval' && allowPorts(choicesOfApproval(a)).includes(expiryPort(choicesOfApproval(a))))
  const { inn, isGate, openPath, reach } = approvalPaths(g, byId)
  const writes = g.steps.filter((s) => s.kind === 'connector.call' && sideEffectOf(s))
  const sources = g.steps.filter((s) => EXTERNAL_KINDS.has(s.kind) || extra.has(s.id))
  for (const w of writes) {
    const bare = sources.find((src) => openPath(src.id, w.id))
    if (bare) {
      const hint = expiryAsAllow ? `. Bước '${expiryAsAllow.name}' đang dùng cổng hết hạn làm cổng cho phép: hãy thêm lựa chọn Từ chối làm cổng hết hạn` : ''
      add('MISSING_APPROVAL', w.id, `Bước '${w.name}' ghi qua kết nối nhưng có đường từ '${bare.name}' tới đây không qua bước Chờ duyệt (cổng cho phép)${hint}`)
    }

    // Thẻ duyệt gần nhất: đi ngược từ w, dừng ở cạnh cổng cho phép.
    const gates = nearestGates(inn, isGate, w.id)
    if (!gates.size) continue
    // Chỉ khi có nguồn ngoài phía trước (đồ không nhiễm xuất bản được).
    const hasExt = sources.some((src) => src.id !== w.id && reach(src.id).has(w.id))
    if (!hasExt) continue
    const after = new Set<string>()
    for (const a of gates) for (const x of reachableFrom(g, [a])) if (x !== a) after.add(x)
    const bad = new Set<string>()
    for (const v of varsOfStep(w)) if (v.stepId !== 'run' && byId.has(v.stepId) && after.has(v.stepId) && !gates.has(v.stepId)) bad.add(byId.get(v.stepId)!.name)
    for (const name of bad) add('MISSING_APPROVAL', w.id, `Bước '${w.name}' dùng biến của bước '${name}' nằm sau thẻ duyệt gần nhất: người duyệt chưa thấy được giá trị đó`)
    const args = (STEP_CONFIG['connector.call'].safeParse(w.config).data?.args ?? {}) as Record<string, unknown>
    for (const [name, raw] of Object.entries(args)) {
      const refs: VarRef[] = []
      const walk = (v: unknown): void => { if (typeof v === 'string') refs.push(...varsIn(v)); else if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === 'object') Object.values(v).forEach(walk) }
      walk(raw)
      if (refs.some((r) => gates.has(r.stepId)) && refs.some((r) => r.stepId !== 'run' && !gates.has(r.stepId)))
        add('MISSING_APPROVAL', w.id, `Bước '${w.name}', tham số '${name}' trộn biến của bước Chờ duyệt với biến của bước khác: người duyệt không thấy được giá trị cuối cùng, hãy tách thành hai tham số`)
    }
  }
}

function hasCycleAnywhere(g: Graph): boolean {
  const ids = new Set(g.steps.map((s) => s.id))
  const indeg = new Map([...ids].map((i) => [i, 0]))
  const edges = g.edges.filter((e) => ids.has(e.from) && ids.has(e.to))
  for (const e of edges) indeg.set(e.to, indeg.get(e.to)! + 1)
  const queue = [...indeg].filter(([, d]) => d === 0).map(([k]) => k)
  let n = 0
  while (queue.length) {
    const x = queue.pop()!
    n++
    for (const e of edges) if (e.from === x) { indeg.set(e.to, indeg.get(e.to)! - 1); if (indeg.get(e.to) === 0) queue.push(e.to) }
  }
  return n < ids.size
}

// ---------- Mã lỗi bước và schema đầu ra ----------

export type StepErrorCode = 'VAR_MISSING' | 'BOT_NO_SUBMIT' | 'BOT_TIMEOUT' | 'BOT_ERROR' | 'BUDGET_EXCEEDED' | 'NO_AUX_MODEL' | 'GOOGLE_NOT_CONNECTED' | 'TABLE_CHANGED' | 'INVALID_VALUE' | 'ROW_NOT_FOUND' | 'CHANNEL_ERROR' | 'NO_APPROVER_LEFT' | 'INTERRUPTED' | 'OTHER_ERROR'
  | 'FORMULA_INVALID' | 'CONNECTOR_MISSING' | 'CONNECTOR_DENIED' | 'CONNECTOR_CHANGED' | 'CONNECTOR_ERROR' | 'NEEDS_APPROVAL' | 'TRANSIENT'
  | 'CHILD_DISABLED' | 'CHILD_FAILED' | 'TOO_MANY_ITEMS' | 'NOT_A_LIST' | 'BRANCH_FAILED' | 'LOOP_BLOCKED'

/** Mã lỗi NC25 (workflow con, lặp, song song, chặn vòng) kèm lời tiếng Việt: handler và nơi hiện lỗi dùng chung. Lời không chứa giá trị khách. */
export const FLOW_ERROR_TEXT = {
  CHILD_DISABLED: 'Workflow được gọi đang tắt hoặc đã lưu trữ',
  CHILD_FAILED: 'Workflow được gọi báo lỗi',
  TOO_MANY_ITEMS: 'Danh sách có nhiều phần tử hơn mức cho phép',
  NOT_A_LIST: 'Giá trị ở ô danh sách không phải là một danh sách',
  BRANCH_FAILED: 'Một nhánh song song báo lỗi',
  LOOP_BLOCKED: 'Chuỗi gọi vượt giới hạn nên bị chặn để tránh vòng vô tận',
} as const satisfies Partial<Record<StepErrorCode, string>>

export const RunStatusZ = z.enum(['queued', 'running', 'waiting', 'succeeded', 'failed', 'cancelled'])
export const StepStatusZ = z.enum(['running', 'waiting', 'succeeded', 'failed', 'skipped', 'cancelled'])
export const WaitReasonZ = z.enum(['bot', 'approval', 'timer', 'link', 'email', 'retry', 'children'])
/** NC25b: ai được gọi workflow (cột `workflow.callers`; không thuộc đồ). */
export const CallersZ = z.object({
  workflows: z.boolean().default(true),
  bots: z.array(z.object({ botId: z.string().min(1), auto: z.boolean().default(false) })).max(20).default([]),
})
export type Callers = z.infer<typeof CallersZ>
/** Cài đặt "ai được gọi" khi đọc (workflows.get): kèm tên bot để hiện. */
export const CallersViewZ = z.object({
  workflows: z.boolean(),
  bots: z.array(z.object({ botId: z.string(), name: z.string(), auto: z.boolean() })),
})

export const RunTriggerZ = z.enum(['manual', 'schedule', 'webhook', 'table_row', 'channel', 'form', 'test_step', 'call', 'bot', 'app', 'email'])

export const WorkflowSummaryZ = z.object({
  id: z.string(), name: z.string(), description: z.string().nullable(), status: z.enum(['draft', 'on', 'off']),
  triggerKind: z.enum(STEP_KINDS).nullable(),
  lastRun: z.object({ id: z.string(), status: RunStatusZ, at: z.iso.datetime() }).nullable(),
  runs7d: z.number().int(), updatedAt: z.iso.datetime(), archivedAt: z.iso.datetime().nullable(),
  /** Bản đang xuất bản người dùng thấy ở danh sách: Bật gửi lại mã này để máy chủ báo STALE khi có bản mới hơn. Máy chủ cũ: vắng. */
  currentVersionId: z.string().nullable().optional(),
})
export const TriggerInfoZ = z.object({ webhookUrl: z.string().nullable(), formUrl: z.string().nullable(), routineId: z.string().nullable() })
/** Báo lỗi: first = lỗi đầu chuỗi và lỗi thứ 5; every = mỗi lần (tối đa 1 tin/10 phút); off = không báo. userIds: người nhận thêm (run_as luôn nhận). */
export const AlertZ = z.object({ mode: z.enum(['first', 'every', 'off']), userIds: z.array(z.string()).max(10).default([]) })
export type Alert = z.infer<typeof AlertZ>
export const WorkflowDetailZ = WorkflowSummaryZ.extend({
  spaceId: z.string(), draft: GraphZ, draftRevision: z.number().int(), pins: z.record(z.string(), z.unknown()),
  currentVersion: z.object({ id: z.string(), version: z.number().int(), createdAt: z.iso.datetime() }).nullable(),
  runAs: z.object({ id: z.string(), name: z.string() }).nullable(),
  createdBy: z.string(), canDelete: z.boolean(), trigger: TriggerInfoZ, alert: AlertZ,
  /** NC25b: ai được gọi (workflow khác, bot). Máy chủ cũ: vắng. */
  callers: CallersViewZ.optional(),
  /** NC25b: trang App đọc được kết quả; các trang đang gắn workflow này. Máy chủ cũ: vắng. */
  appOutput: z.boolean().optional(),
  appPages: z.array(z.object({ pageId: z.string(), title: z.string(), key: z.string() })).optional(),
})
export const VersionZ = z.object({
  id: z.string(), version: z.number().int(), note: z.string().nullable(),
  publishedBy: z.object({ id: z.string(), name: z.string() }), createdAt: z.iso.datetime(),
})
export const StepRunZ = z.object({
  id: z.string(), stepId: z.string(), seq: z.number().int(), attempt: z.number().int(), status: StepStatusZ,
  waitReason: WaitReasonZ.nullable(), dueAt: z.iso.datetime().nullable(), port: z.string().nullable(),
  /** Chỉ dòng đang chờ thử lại (wait_reason retry): số lượt còn lại sau lần này (lần thử kế tiếp là 4 - retryLeft). Dòng khác hay máy chủ cũ: vắng hoặc null. */
  retryLeft: z.number().int().nullable().optional(),
  input: z.unknown(), output: z.unknown(), errorCode: z.string().nullable(), error: z.string().nullable(),
  botRunId: z.string().nullable(), botThreadId: z.string().nullable(),
  /** Bot của luồng đã chạy thật; chỉ có khi botThreadId được trả (người xem là chủ luồng). */
  botId: z.string().nullable(),
  startedAt: z.iso.datetime(), endedAt: z.iso.datetime().nullable(),
})
export const RunSummaryZ = z.object({
  id: z.string(), mode: z.enum(['real', 'test']), trigger: RunTriggerZ, status: RunStatusZ, error: z.string().nullable(),
  createdAt: z.iso.datetime(), endedAt: z.iso.datetime().nullable(),
  /** Bước đang chờ hoặc bước lỗi. */
  at: z.object({ stepId: z.string(), name: z.string(), status: StepStatusZ }).nullable(),
  /**
   * Lần chạy từ tin kênh mà người xem không nối/trực kênh đó: chỉ thấy trạng thái và thời gian; error, input, đầu ra, lỗi từng bước bị giấu (null).
   * Web hiện "Chỉ người trực kênh xem được nội dung". Vắng mặt (máy chủ cũ) coi như không giới hạn.
   */
  restricted: z.boolean().optional(),
  /** Lần chạy dừng vì bị chặn: bước lỗi cuối có mã LOOP_BLOCKED (chặn vòng, chặn tạo con…). Runtime từ chối chạy lại. Vắng mặt coi như không. */
  blocked: z.boolean().optional(),
})
export const RunDetailZ = RunSummaryZ.extend({
  graph: GraphZ, input: z.unknown(), steps: z.array(StepRunZ), versionId: z.string().nullable(), linkUrl: z.string().nullable(),
  /** Bước lỗi trong phiên bản hiện hành khác. */
  retryNeedsConfig: z.boolean(),
  /** Người xem được chạy lại với cấu hình mới (chỉ người chạy, run_as). */
  canUseCurrentConfig: z.boolean(),
  /** NC25: lần chạy con theo bước Gọi/Lặp/Song song của lần chạy này (chỉ con số, không mang nội dung của con). running gồm cả đang chờ chạy và đang chờ. */
  childrenSummary: z.array(z.object({ stepId: z.string(), total: z.number().int(), ok: z.number().int(), failed: z.number().int(), running: z.number().int() })).default([]),
  /** NC25: lần chạy này là con: lần chạy cha, bước sinh ra nó và thứ tự (phần tử, nhánh). Gốc: null. */
  parent: z.object({ runId: z.string(), stepId: z.string(), index: z.number().int() }).nullable().default(null),
})
/** NC25: một lần chạy con trong danh sách con của một bước. Gốc bị hạn chế (tin kênh) thì con cũng bị: error null, restricted true. */
export const ChildRunZ = z.object({
  id: z.string(), index: z.number().int(), kind: z.enum(['call', 'item', 'branch']), status: RunStatusZ, error: z.string().nullable(), restricted: z.boolean(),
  createdAt: z.iso.datetime(), endedAt: z.iso.datetime().nullable(),
  /** Bước đang chờ hoặc bước lỗi của con. */
  at: z.object({ stepId: z.string(), name: z.string(), status: StepStatusZ }).nullable(),
})
export const WorkflowWriteViewZ = z.object({
  step: z.string(), source: z.string(), op: z.string(),
  /** Kết nối riêng của người chạy hay dùng chung (M5). */
  via: z.enum(['mine', 'shared']).optional(),
  /** `type`: kiểu giá trị sẽ gửi (chuỗi "true" khác đúng/sai true). */
  args: z.array(z.object({ name: z.string(), value: z.string().nullable(), type: z.enum(['string', 'number', 'boolean', 'null', 'array', 'object']).optional() })),
  /** Có bước đọc dữ liệu ngoài sau thẻ nên lời gọi ghi này sẽ/có thể bị chặn lúc chạy (I4). */
  blocked: z.string().optional(),
})
export type WorkflowWriteView = z.infer<typeof WorkflowWriteViewZ>
export const WorkflowApprovalZ = z.object({
  id: z.string(), workflowId: z.string(), workflowName: z.string(), stepName: z.string(), runId: z.string(), proposal: z.string(),
  choices: z.array(z.object({ key: z.string(), name: z.string() })), expiresAt: z.iso.datetime(),
  /** NC24: lời gọi ghi sẽ chạy sau thẻ, giá trị đủ không rút gọn (web rút gọn khi hiện). value null = chưa có lúc duyệt, bước đó sẽ bị chặn. */
  writes: z.array(WorkflowWriteViewZ).default([]),
  /**
   * NC25 duyệt cả lô: cột hiện (tên), từng dòng (ô theo cột, lời gọi ghi của con tính sẵn cho dòng đó) và các dòng đã chọn khi đã quyết.
   * Trình duyệt chỉ gửi chỉ số dòng; máy chủ lọc dòng.
   */
  batch: z.object({
    columns: z.array(z.string()),
    rows: z.array(z.object({ cells: z.array(z.string()), writes: z.array(WorkflowWriteViewZ) })),
    picked: z.array(z.number().int()).nullable(),
    /** Lựa chọn tính là duyệt (`allowPorts`): web ghi số dòng lên nút đó và khoá nó khi không chọn dòng nào. Máy chủ cũ: vắng (web coi `approve` là duyệt). */
    allow: z.array(z.string()).optional(),
  }).optional(),
  decision: z.string().nullable(), decidedBy: z.object({ id: z.string(), name: z.string() }).nullable(), decidedAt: z.iso.datetime().nullable(),
})

export type RunTrigger = z.infer<typeof RunTriggerZ>
export type RunStatus = z.infer<typeof RunStatusZ>
export type WaitReason = z.infer<typeof WaitReasonZ>
export type WorkflowApprovalView = z.infer<typeof WorkflowApprovalZ>
