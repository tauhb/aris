import { readJsonLimited } from '@aris/contracts/model-egress'
import { credentialsForSpace, directlyCallable, listSecrets, open, readFile, schema, secretValues, SKILL_LIMITS, SKILL_NAME, usableChain, type Db } from '@aris/db'
import { eq } from 'drizzle-orm'
import { callModel, isSwitchStatus } from '../model-call.ts'
import { recordUsage, usageFromCompletion, holdBudget, charsOf } from '../usage.ts'
import { loadSteps, type RecordedStep } from './teach.ts'

const TOOLS = ['browser_navigate', 'browser_act', 'computer_act', 'fill_secret', 'request_takeover', 'shell'] as const
const HOW = ['fill_secret', 'request_takeover'] as const
type Tool = (typeof TOOLS)[number]

export interface SkillDraft {
  name: string; description: string
  whenToUse: string
  inputs: Array<{ key: string; label: string; example: string; secret?: false }>
  secrets: Array<{ label: string; how: 'fill_secret' | 'request_takeover'; secretName?: string }>
  steps: Array<{ text: string; tool?: Tool; fromStep?: number }>
  check: string; output: string
  approval: string
  onError: string
}
type Part = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }
export type ChatMessages = Array<{ role: 'system' | 'user' | 'assistant'; content: string | Part[] }>

export class DraftError extends Error { constructor(m: string) { super(m); this.name = 'DraftError' } }

const MAX_FRAMES = 4
const INPUT_KEY = /^[a-z][a-z0-9_]{0,39}$/
/** Nhãn hay khoá trông như bí mật thì không được làm đầu vào. */
const SECRET_LIKE = /mật\s*khẩu|mat[\s_-]*khau|password|passwd|\bpass\b|\bpw\b|otp|mã\s*xác|ma[\s_-]*xac|one[\s_-]*time|\bpin\b|cvv|cc[\s_-]*(number|csc|exp)/i

const SYSTEM = `Bạn soạn một skill (cách làm việc) cho trợ lý máy tính từ các thao tác người dùng vừa làm mẫu.
Chỉ trả về một object JSON, không kèm chữ nào khác, đúng các trường:
{"name": "kebab-case không dấu, ≤64 ký tự",
 "description": "bắt đầu bằng \\"Dùng khi\\", ≤300 ký tự",
 "whenToUse": "khi nào dùng skill này",
 "inputs": [{"key": "snake_case", "label": "nhãn", "example": "giá trị người dùng đã gõ"}],
 "secrets": [{"label": "nhãn", "how": "fill_secret" | "request_takeover", "secretName": "tên bí mật đã có (nếu biết)"}],
 "steps": [{"text": "việc cần làm, dùng {{key}} cho đầu vào", "tool": "browser_navigate" | "browser_act" | "computer_act" | "fill_secret" | "request_takeover" | "shell", "fromStep": số thứ tự thao tác gốc}],
 "check": "cách kiểm tra đã làm đúng", "output": "trả lại gì cho người dùng",
 "approval": "việc nào phải hỏi người trước (gửi, thanh toán, xoá…)", "onError": "xử lý khi lỗi"}
Quy tắc:
- Giá trị người dùng đã gõ hay chọn mà lần sau có thể khác (email, tháng, mã đơn…) thành mục inputs, example là giá trị đã gõ; bước dùng {{key}}.
- Thao tác ghi "bí mật" không có giá trị và không bao giờ là input: thêm một mục secrets; bước đó dùng tool fill_secret (kèm tên bí mật nếu có trong danh sách) hoặc request_takeover (OTP không có trong bí mật; mã 2 lớp đã lưu trong bí mật thì dùng fill_secret).
- Mô tả bước theo vai trò và tên phần tử (nút "Tra cứu", ô "Email") để browser_act tìm được.
- Ghi chú của người dùng là ý định của họ, dùng để hiểu và đặt tên cho đúng.
- Viết tiếng Việt, ngắn gọn.`

const where = (s: RecordedStep) => {
  const t = s.target
  if (!t) return s.x !== undefined ? `toạ độ (${s.x},${s.y}), không nhận ra phần tử` : 'trang'
  const name = t.name || t.label || t.placeholder || t.text || t.selector
  return `${t.role || t.tag} "${name}"`
}

/** Một dòng mô tả thao tác cho model; bước bí mật không bao giờ có giá trị. */
function describe(s: RecordedStep, n: number): string {
  const val = s.secret ? ' = (bí mật, không ghi giá trị)' : s.value !== undefined ? ` = "${s.value}"` : ''
  const act = s.kind === 'navigate' ? `Mở trang ${s.url}` : s.kind === 'key' ? `Nhấn phím ${s.key ?? ''} ở ${where(s)}` : `${s.kind} ${where(s)}${val}`
  const page = s.kind === 'navigate' ? '' : ` — trang "${s.title}" (${s.url})`
  return `${n}. ${act}${page}${s.note ? `\n   Ghi chú của người dùng: ${s.note}` : ''}`
}

/** Chọn ≤4 ảnh mốc: bước đầu, bước cuối, rồi các bước có ghi chú. Trả số thứ tự bước (1-based). */
export function pickFrames(steps: RecordedStep[]): number[] {
  const has = steps.map((s, i) => (s.frameFileId ? i + 1 : 0)).filter(Boolean)
  if (!has.length) return []
  const want = [has[0], has.at(-1)!, ...steps.map((s, i) => (s.note && s.frameFileId ? i + 1 : 0)).filter(Boolean)]
  return [...new Set(want)].slice(0, MAX_FRAMES).sort((a, b) => a - b)
}

export function draftPrompt(steps: RecordedStep[], frames: Array<{ step: number; data: string }>, secretNames: string[] = []): ChatMessages {
  const lines = steps.map((s, i) => describe(s, i + 1)).join('\n')
  const known = secretNames.length ? `\n\nBí mật đã lưu trong space (chỉ có tên): ${secretNames.join(', ')}` : ''
  const text = `Các thao tác người dùng đã làm mẫu:\n${lines}${known}`
  const imgs = frames.slice(0, MAX_FRAMES)
  if (!imgs.length) return [{ role: 'system', content: SYSTEM }, { role: 'user', content: text }]
  const parts: Part[] = [{ type: 'text', text }]
  for (const f of imgs) parts.push({ type: 'text', text: `Ảnh màn hình sau bước ${f.step}:` }, { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${f.data}` } })
  return [{ role: 'system', content: SYSTEM }, { role: 'user', content: parts }]
}

const isStr = (v: unknown): v is string => typeof v === 'string'

/**
 * Kiểm JSON bản nháp; ném DraftError có thông điệp rõ. ctx (khi có) kiểm thêm bí mật:
 * không giá trị bí mật nào của space nằm trong nháp, bước bí mật phải sang `secrets` và dùng fill_secret/request_takeover.
 */
export function parseDraft(json: unknown, ctx: { steps?: RecordedStep[]; secretValues?: string[] } = {}): SkillDraft {
  const bad: string[] = []
  if (!json || typeof json !== 'object' || Array.isArray(json)) throw new DraftError('bản nháp phải là một object JSON')
  const j = json as Record<string, unknown>
  const text = (k: string, max = 4000) => {
    const v = j[k]
    if (!isStr(v) || !v.trim()) { bad.push(`thiếu trường ${k}`); return '' }
    if (v.length > max) bad.push(`${k} quá ${max} ký tự`)
    return v.trim()
  }
  const name = text('name', SKILL_LIMITS.name)
  if (name && !SKILL_NAME.test(name)) bad.push('name phải là kebab-case không dấu (vd. xem-cong-no)')
  const description = text('description', SKILL_LIMITS.description)
  if (description && !description.startsWith('Dùng khi')) bad.push('description phải bắt đầu bằng "Dùng khi"')
  const whenToUse = text('whenToUse'), check = text('check'), output = text('output'), approval = text('approval'), onError = text('onError')

  const inputs: SkillDraft['inputs'] = []
  if (!Array.isArray(j.inputs)) bad.push('thiếu mảng inputs')
  else for (const [i, x] of (j.inputs as Array<Record<string, unknown>>).entries()) {
    if (!x || !isStr(x.key) || !INPUT_KEY.test(x.key)) { bad.push(`inputs[${i}].key phải là snake_case`); continue }
    if (!isStr(x.label) || !x.label.trim() || !isStr(x.example)) { bad.push(`inputs[${i}] thiếu label hoặc example`); continue }
    if (SECRET_LIKE.test(x.key) || SECRET_LIKE.test(x.label)) { bad.push(`inputs[${i}] trông như bí mật: chuyển sang mục secrets`); continue }
    inputs.push({ key: x.key, label: x.label.trim(), example: x.example })
  }
  const secrets: SkillDraft['secrets'] = []
  if (!Array.isArray(j.secrets)) bad.push('thiếu mảng secrets')
  else for (const [i, x] of (j.secrets as Array<Record<string, unknown>>).entries()) {
    if (!x || !isStr(x.label) || !(HOW as readonly unknown[]).includes(x.how)) { bad.push(`secrets[${i}] cần label và how là fill_secret hoặc request_takeover`); continue }
    secrets.push({ label: x.label, how: x.how as SkillDraft['secrets'][number]['how'], ...(isStr(x.secretName) && x.secretName ? { secretName: x.secretName } : {}) })
  }
  const steps: SkillDraft['steps'] = []
  const keys = new Set(inputs.map((x) => x.key))
  if (!Array.isArray(j.steps) || !j.steps.length) bad.push('thiếu các bước (steps)')
  else for (const [i, x] of (j.steps as Array<Record<string, unknown>>).entries()) {
    if (!x || !isStr(x.text) || !x.text.trim()) { bad.push(`steps[${i}] thiếu text`); continue }
    if (x.tool !== undefined && !(TOOLS as readonly unknown[]).includes(x.tool)) bad.push(`steps[${i}].tool không hợp lệ`)
    if (x.fromStep !== undefined && !Number.isInteger(x.fromStep)) bad.push(`steps[${i}].fromStep phải là số nguyên`)
    for (const m of x.text.matchAll(/\{\{\s*([^}\s]+)\s*\}\}/g)) if (!keys.has(m[1])) bad.push(`steps[${i}] dùng {{${m[1]}}} nhưng không có trong inputs`)
    steps.push({ text: x.text.trim(), ...(x.tool !== undefined ? { tool: x.tool as Tool } : {}), ...(Number.isInteger(x.fromStep) ? { fromStep: x.fromStep as number } : {}) })
  }

  const draft: SkillDraft = { name, description, whenToUse, inputs, secrets, steps, check, output, approval, onError }
  if (ctx.steps || ctx.secretValues) {
    const all = JSON.stringify(json)
    // Giá trị ngắn (1–2 ký tự) trùng ngẫu nhiên quá dễ, bỏ qua.
    const values = [...(ctx.secretValues ?? []), ...(ctx.steps ?? []).filter((s) => s.secret && s.value).map((s) => s.value!)].filter((v) => v.length >= 3)
    if (values.some((v) => all.includes(v))) bad.push('bản nháp chứa giá trị của một bí mật; bước bí mật không được có giá trị, dùng mục secrets')
    const secretSteps = new Set((ctx.steps ?? []).flatMap((s, i) => (s.secret ? [i + 1] : [])))
    if (secretSteps.size && !secrets.length) bad.push('có thao tác bí mật nhưng mục secrets trống')
    for (const [i, s] of steps.entries()) {
      if (s.fromStep && secretSteps.has(s.fromStep) && !(s.tool === 'fill_secret' || s.tool === 'request_takeover')) bad.push(`steps[${i}] là thao tác bí mật: phải dùng fill_secret hoặc request_takeover`)
    }
  }
  if (bad.length) throw new DraftError(bad.join('; '))
  return draft
}

/** Thân skill dạng Markdown. */
export function toMarkdown(d: SkillDraft): string {
  const tool = (t?: string) => (t ? ` (\`${t}\`)` : '')
  const out = [
    `# ${d.name}`, '', d.description, '',
    '## Khi nào dùng', '', d.whenToUse, '',
    '## Đầu vào', '',
    ...(d.inputs.length ? ['| Khoá | Nhãn | Ví dụ |', '|---|---|---|', ...d.inputs.map((x) => `| \`{{${x.key}}}\` | ${x.label} | ${x.example} |`)] : ['Không có.']), '',
    ...(d.secrets.length ? ['## Bí mật', '', ...d.secrets.map((s) => `- ${s.label}: ${s.how === 'fill_secret' ? `điền bằng \`fill_secret\`${s.secretName ? ` tên \`${s.secretName}\`` : ''}` : 'nhờ người nhập bằng `request_takeover`'}. Không bao giờ ghi giá trị.`), ''] : []),
    '## Các bước', '', ...d.steps.map((s, i) => `${i + 1}. ${s.text}${tool(s.tool)}`), '',
    '## Kiểm tra', '', d.check, '',
    '## Đầu ra', '', d.output, '',
    '## Cần duyệt', '', d.approval, '',
    '## Khi lỗi', '', d.onError, '',
  ]
  const md = out.join('\n')
  if (md.length > SKILL_LIMITS.body) throw new DraftError(`thân skill quá ${SKILL_LIMITS.body} ký tự`)
  return md
}

/** Bóc JSON từ câu trả lời (có thể bọc trong ```json). */
function jsonOf(text: string): unknown {
  const t = text.trim()
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(t)?.[1]
  const body = fenced ?? t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1)
  try { return JSON.parse(body) } catch { throw new DraftError('câu trả lời không phải JSON hợp lệ') }
}

/**
 * Soạn bản nháp bằng chuỗi model của bot (gọi thẳng endpoint OpenAI-compatible như vision.ts).
 * Model lỗi đổi được (isSwitchStatus, lỗi mạng) thì sang model sau; ảnh mốc chỉ gửi cho model có thị giác.
 * JSON sai thì cho model sửa một lần kèm lỗi, ở đúng model đã trả lời; vẫn sai thì ném DraftError.
 */
export async function makeDraft(d: { db: Db; master: Buffer; fetch?: typeof fetch }, botId: string, sessionId: string): Promise<SkillDraft> {
  const [b] = await d.db.select().from(schema.bot).where(eq(schema.bot.id, botId))
  if (!b) throw new DraftError('không tìm thấy bot')
  const creds = (await credentialsForSpace(d.db, b.orgId, b.spaceId)).filter(directlyCallable)
  const chain = (await usableChain(d.db, b)).flatMap((ref) => {
    const cred = creds.find((c) => c.id === ref.slice(0, ref.indexOf('/')))
    return cred ? [{ ref, cred, model: ref.slice(ref.indexOf('/') + 1) }] : []
  })
  if (!chain.length) throw new DraftError('bot chưa có model nào dùng được')
  const steps = await loadSteps(d.db, d.master, botId, sessionId)
  if (!steps.length) throw new DraftError('chưa ghi được thao tác nào')
  let frames: Array<{ step: number; data: string }> | undefined
  const loadFrames = async () => {
    const out: Array<{ step: number; data: string }> = []
    for (const n of pickFrames(steps)) {
      const f = await d.db.transaction((tx) => readFile(tx, d.master, steps[n - 1].frameFileId!))
      if (f) out.push({ step: n, data: f.data.toString('base64') })
    }
    return out
  }
  const { names, values } = await d.db.transaction(async (tx) => ({
    names: (await listSecrets(tx, { spaceId: b.spaceId })).map((s) => s.name),
    values: await secretValues(tx, d.master, { spaceId: b.spaceId }),
  }))
  const doFetch = d.fetch ?? callModel
  // Các lượt sửa JSON, nối sau prompt của từng model; model đã trả lời lần trước (lần sửa quay lại đúng nó).
  const fixes: ChatMessages = []
  const noJson = new Set<string>()
  let from = 0
  const ask = async (): Promise<string> => {
    let err: unknown = new DraftError('không có model nào trả lời')
    for (let i = from; i < chain.length; i++) {
      const { ref, cred, model } = chain[i]
      const vision = cred.visionModels.includes(model)
      if (vision && !frames) frames = await loadFrames()
      const messages = [...draftPrompt(steps, vision ? frames! : [], names), ...fixes]
      const key = open(d.master, cred.apiKey, `model_credential:${cred.id}`)
      const hold = await holdBudget(d.db, { orgId: b.orgId, botId: b.id, model: ref, inputChars: charsOf(messages), maxOutput: 4000 })
      if (!hold) { err = new DraftError('đã chạm trần chi tiêu'); break }
      let r: Response
      try {
        try {
          for (;;) {
            r = await doFetch(`${cred.baseUrl.replace(/\/$/, '')}/chat/completions`, {
              method: 'POST', signal: AbortSignal.timeout(120_000),
              headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
              body: JSON.stringify({ model, max_tokens: 4000, messages, ...(noJson.has(ref) ? {} : { response_format: { type: 'json_object' } }) }),
            })
            // Model không hỗ trợ response_format: hỏi lại không có nó.
            if (r.status === 400 && !noJson.has(ref)) { noJson.add(ref); continue }
            break
          }
        } catch (e) { err = e; continue }
        if (!r.ok) {
          err = new DraftError(`model ${model} trả lỗi ${r.status}`)
          if (isSwitchStatus(r.status)) continue
          throw err
        }
        // Server model do thành viên chọn: đọc có giới hạn dung lượng, không r.json() nuốt hết vào bộ nhớ runtime dùng chung.
        const j = await readJsonLimited<{ usage?: Record<string, any>; choices?: Array<{ message?: { content?: string; reasoning_content?: string } }> }>(r as never)
        const tokens = usageFromCompletion(j)
        if (tokens) await recordUsage(d.db, { orgId: b.orgId, spaceId: b.spaceId, botId: b.id, kind: 'teach_draft', model: ref, callId: hold.callId, ...tokens })
        from = i
        const m = j.choices?.[0]?.message
        return m?.content?.trim() || m?.reasoning_content?.trim() || ''
      } finally { await hold.release() }
    }
    throw err
  }
  let last: DraftError | null = null
  for (let attempt = 0; attempt < 2; attempt++) {
    const reply = await ask()
    try {
      return parseDraft(jsonOf(reply), { steps, secretValues: values })
    } catch (e) {
      if (!(e instanceof DraftError)) throw e
      last = e
      // Không gửi lại câu trả lời có chứa bí mật.
      const leaked = values.some((v) => v.length >= 3 && reply.includes(v))
      if (!leaked) fixes.push({ role: 'assistant', content: reply })
      fixes.push({ role: 'user', content: `Bản nháp chưa hợp lệ: ${e.message}. Trả lại toàn bộ JSON đã sửa, chỉ JSON.` })
    }
  }
  throw last ?? new DraftError('không soạn được bản nháp')
}
