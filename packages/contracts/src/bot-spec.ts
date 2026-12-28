// Kiểu BotSpec (bản chụp cấu hình bot) và các hàm thuần. Không dùng node:crypto vì web import gói này.
// packages/contracts/src/bot-spec.ts
import { z } from 'zod'

/** Độ dài tối đa của chỉ dẫn bot. */
export const INSTRUCTIONS_MAX = 20_000
const nul = z.string().nullable()
/** Chế độ duyệt: ask (Hỏi), risky (Chỉ việc rủi ro), auto (Tự động), never (Không hỏi). */
export const ApprovalMode = z.enum(['ask', 'risky', 'auto', 'never'])
export type ApprovalMode = z.infer<typeof ApprovalMode>
export const BotSpecZ = z.object({
  specVersion: z.literal(1),
  name: z.string(), mascot: z.string(), description: z.string(), instructions: z.string(),
  models: z.array(z.object({ credentialId: z.string(), modelId: z.string() })),
  thinking: nul, costReport: z.enum(['off', 'always', 'near_limit']), kbDocsOnly: z.boolean(),
  skillsOnlyAssigned: z.boolean(),
  skills: z.array(z.object({ skillId: z.string(), name: z.string(), description: z.string(), contentHash: z.string() })),
  connectorsOnlyAssigned: z.boolean(),
  connections: z.array(z.object({ connectorId: z.string(), connectionId: z.string(), label: z.string() })),
  approvalMode: ApprovalMode, disabledTools: z.array(z.string()), fleetEnabled: z.boolean(), memoryReview: z.boolean(),
  computerKind: z.enum(['team', 'private']), computerId: nul, offlineMode: z.enum(['wait', 'sandbox', 'fail']),
  engine: z.enum(['dsh', 'agent']), agent: nul, agentComputerId: nul, agentModel: nul,
  voiceCredentialId: nul, voiceId: nul,
})
export type BotSpec = z.infer<typeof BotSpecZ>
export type SpecSkill = BotSpec['skills'][number]
export const VersionSourceZ = z.enum(['initial', 'panel', 'chat', 'undo', 'restore', 'draft', 'skill', 'drift'])
export type VersionSource = z.infer<typeof VersionSourceZ>
export const BOT_VERSION_KEEP = 100
export const VERSION_NOTE_MAX = 200

/** So sánh sâu hai mảng đã có thứ tự cố định. */
const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

/** Số lớn hơn là nới quyền hơn. */
const MODE_RANK = { ask: 0, risky: 1, auto: 2, never: 3 } as const
const MODE_LABEL = { ask: 'Hỏi', risky: 'Chỉ việc rủi ro', auto: 'Tự động', never: 'Không hỏi' } as const
/** Quay về bản cũ không đổi mức duyệt: mức là quyết định của người, không phải nội dung của bot. */
export const keepApprovalMode = (target: BotSpec, live: BotSpec): BotSpec => ({ ...target, approvalMode: live.approvalMode })
const computerKey = (s: BotSpec) => `${s.computerKind}:${s.computerId ?? ''}`

/** Khoá các nhóm quyền rộng hơn khi đi từ `from` sang `to`. */
export function widensPermissions(from: BotSpec, to: BotSpec): string[] {
  const out: string[] = []
  if (MODE_RANK[to.approvalMode] > MODE_RANK[from.approvalMode]) out.push('approvalMode')
  if (from.disabledTools.some((t) => !to.disabledTools.includes(t))) out.push('disabledTools')
  if (to.fleetEnabled && !from.fleetEnabled) out.push('fleetEnabled')
  if (from.skillsOnlyAssigned && !to.skillsOnlyAssigned) out.push('skillsOnlyAssigned')
  if ((from.connectorsOnlyAssigned && !to.connectorsOnlyAssigned) || to.connections.some((c) => !from.connections.some((f) => f.connectionId === c.connectionId))) out.push('connections')
  if (computerKey(from) !== computerKey(to)) out.push('computer')
  if (to.engine === 'agent' && (from.engine !== 'agent' || from.agent !== to.agent || from.agentComputerId !== to.agentComputerId)) out.push('engine')
  return out
}

export type PermissionRow = { key: string; label: string; before: string; after: string; widens: boolean }
export function permissionRows(from: BotSpec, to: BotSpec, labels: { connection(id: string): string; computer(id: string | null): string }): PermissionRow[] {
  const wide = new Set(widensPermissions(from, to))
  const yes = (b: boolean) => (b ? 'Bật' : 'Tắt')
  const list = (xs: string[]) => xs.length ? xs.join(', ') : '(không)'
  const comp = (s: BotSpec) => s.computerId ? labels.computer(s.computerId) : s.computerKind === 'private' ? 'Private' : 'Team'
  const rows: Array<[string, string, string, string, string?]> = [
    ['approvalMode', 'Chế độ duyệt', MODE_LABEL[from.approvalMode], MODE_LABEL[to.approvalMode]],
    ['disabledTools', 'Tool bị tắt', list(from.disabledTools), list(to.disabledTools)],
    ['fleetEnabled', 'Quản lý bot con', yes(from.fleetEnabled), yes(to.fleetEnabled)],
    ['memoryReview', 'Tự nhớ', yes(from.memoryReview), yes(to.memoryReview)],
    ['skillsOnlyAssigned', 'Chỉ dùng skill được gán', yes(from.skillsOnlyAssigned), yes(to.skillsOnlyAssigned)],
    ['connections', 'Kết nối', list(from.connections.map((c) => labels.connection(c.connectionId))), list(to.connections.map((c) => labels.connection(c.connectionId)))],
    ['computer', 'Máy tính', comp(from), comp(to)],
    ['offlineMode', 'Khi máy offline', from.offlineMode, to.offlineMode],
    ['engine', 'Chạy bằng', from.engine === 'agent' ? `CLI ${from.agent ?? ''}` : 'aris', to.engine === 'agent' ? `CLI ${to.agent ?? ''}` : 'aris'],
  ]
  return rows.map(([key, label, before, after]) => ({ key, label, before, after, widens: wide.has(key) }))
}

/** Văn bản kiểu tệp đội NC10 để so từng dòng; không có phần quyền. */
export function renderSpecText(spec: BotSpec, ctx: { modelLabel(credentialId: string, modelId: string): string; bodies: Record<string, string> }): string {
  const y = (s: string) => JSON.stringify(s) === `"${s}"` && !/^[\s-]|:\s|#/.test(s) ? s : JSON.stringify(s)
  const lines = ['---', `name: ${y(spec.name)}`, `mascot: ${spec.mascot}`, `description: ${y(spec.description)}`, 'models:',
    ...spec.models.map((m) => `  - ${ctx.modelLabel(m.credentialId, m.modelId)}`),
    `thinking: ${spec.thinking ?? 'mặc định'}`, `kbDocsOnly: ${spec.kbDocsOnly}`, `costReport: ${spec.costReport}`,
    `skills: [${spec.skills.map((s) => s.name).join(', ')}]`, `connections: [${spec.connections.map((c) => c.label).join(', ')}]`, '---',
    '### Chỉ dẫn', spec.instructions]
  for (const s of spec.skills) lines.push('', `## Skill: ${s.name}`, ctx.bodies[s.skillId] ?? '(không còn nội dung)')
  return lines.join('\n')
}

export function changedLabels(prev: BotSpec | null, next: BotSpec): string[] {
  if (!prev) return []
  const out: string[] = []
  if (prev.name !== next.name) out.push(`tên thành ${next.name}`)
  if (prev.mascot !== next.mascot) out.push('linh vật')
  if (prev.description !== next.description) out.push('mô tả')
  if (prev.instructions !== next.instructions) out.push('chỉ dẫn')
  if (!sameJson(prev.models, next.models) || prev.engine !== next.engine || prev.agent !== next.agent || prev.agentComputerId !== next.agentComputerId || prev.agentModel !== next.agentModel) out.push('model')
  if (prev.thinking !== next.thinking) out.push('mức suy nghĩ')
  if (prev.kbDocsOnly !== next.kbDocsOnly) out.push('chỉ theo tài liệu')
  if (prev.costReport !== next.costReport) out.push('báo chi phí')
  for (const s of next.skills) {
    const p = prev.skills.find((x) => x.skillId === s.skillId)
    if (!p) out.push(`thêm skill ${s.name}`)
    else if (p.contentHash !== s.contentHash) out.push(`nội dung skill ${s.name}`)
  }
  for (const p of prev.skills) if (!next.skills.some((s) => s.skillId === p.skillId)) out.push(`gỡ skill ${p.name}`)
  if (prev.skillsOnlyAssigned !== next.skillsOnlyAssigned) out.push('chỉ dùng skill được gán')
  for (const c of next.connections) if (!prev.connections.some((p) => p.connectionId === c.connectionId)) out.push(`thêm kết nối ${c.label}`)
  for (const p of prev.connections) if (!next.connections.some((c) => c.connectionId === p.connectionId)) out.push(`gỡ kết nối ${p.label}`)
  for (const c of next.connections) {
    const p = prev.connections.find((x) => x.connectionId === c.connectionId)
    if (p && p.label !== c.label) out.push(`đổi tên kết nối ${p.label} → ${c.label}`)
  }
  if (prev.connectorsOnlyAssigned !== next.connectorsOnlyAssigned) out.push('chỉ dùng kết nối được gán')
  if (prev.approvalMode !== next.approvalMode) out.push(`chế độ duyệt ${MODE_LABEL[prev.approvalMode]} → ${MODE_LABEL[next.approvalMode]}`)
  if (!sameJson(prev.disabledTools, next.disabledTools)) out.push('tool bị tắt')
  if (prev.fleetEnabled !== next.fleetEnabled) out.push('quản lý bot con')
  if (prev.memoryReview !== next.memoryReview) out.push('tự nhớ')
  if (computerKey(prev) !== computerKey(next) || prev.offlineMode !== next.offlineMode) out.push('máy tính')
  if (prev.voiceCredentialId !== next.voiceCredentialId || prev.voiceId !== next.voiceId) out.push('giọng')
  return out
}

export const BOT_TEST_LIMITS = { cases: 30, message: 4000, phrases: 10, phrase: 200, rubric: 1000, reply: 4000, caseTimeoutMs: 180_000, parallel: 2 } as const
const phrases = z.array(z.string().trim().min(1).max(BOT_TEST_LIMITS.phrase)).max(BOT_TEST_LIMITS.phrases)
export const BotTestCaseInputZ = z.object({
  message: z.string().trim().min(1).max(BOT_TEST_LIMITS.message),
  mustInclude: phrases, mustExclude: phrases,
  rubric: z.string().trim().max(BOT_TEST_LIMITS.rubric),
}).refine((c) => c.mustInclude.length + c.mustExclude.length > 0 || c.rubric.length > 0, { message: 'Cần ít nhất một tiêu chí: phải có, không được có, hoặc tiêu chí chấm' })
export type BotTestCaseInput = z.infer<typeof BotTestCaseInputZ>

const norm = (s: string) => s.normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim()
export function checkPhrases(reply: string, c: { mustInclude: string[]; mustExclude: string[] }): string[] {
  const r = norm(reply)
  return [...c.mustInclude.filter((p) => !r.includes(norm(p))).map((p) => `Thiếu "${p}"`), ...c.mustExclude.filter((p) => r.includes(norm(p))).map((p) => `Có "${p}"`)]
}
