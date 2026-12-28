// NC23a: bot gọi draft_variants, runtime kiểm đầu vào rồi đăng thẻ `drafts` (2–5 bản email/bài đăng cho người chọn). Không gửi gì đi đâu.
import { schema, type Db } from '@aris/db'
import { checkDraftVariants, type DraftsCard, type DraftVariantsInput } from '@aris/contracts'
import { and, eq } from 'drizzle-orm'
import { HandError } from './computers/hub.ts'
import type { Projector } from './projector.ts'

export type DraftsCall = { callId?: string; botId: string; runId?: string; session?: string; args?: unknown }
export const isDraftsCall = (tool: string): tool is 'drafts.post' => tool === 'drafts.post'

export const DRAFTS_UNAVAILABLE = 'Không hiện được thẻ bản nháp ở đây. Hãy viết các bản ngay trong câu trả lời.'

/** Thẻ chỉ hiện và chọn được ở chat web riêng: thread kind 'bot', lượt do người gõ (trigger 'user', không khoá API), tin gửi không đến từ kênh (Slack, Lark, Telegram, Zalo). */
async function webPrivateTurn(db: Db, botId: string, runId: string | undefined): Promise<boolean> {
  if (!runId) return false
  const [r] = await db.select({ trigger: schema.run.trigger, apiKeyId: schema.run.apiKeyId, botId: schema.run.botId, kind: schema.thread.kind }).from(schema.run).innerJoin(schema.thread, eq(schema.thread.id, schema.run.threadId)).where(eq(schema.run.id, runId))
  if (!r || r.botId !== botId || r.kind !== 'bot' || r.trigger !== 'user' || r.apiKeyId) return false
  const msgs = await db.select({ via: schema.message.via }).from(schema.message).where(and(eq(schema.message.runId, runId), eq(schema.message.role, 'user')))
  return msgs.every((x) => !x.via)
}

const bad = (error: string) => ({ ok: false as const, text: `[DRAFTS_BAD_INPUT] ${error}` })

/** Che từng chuỗi người đọc được của đầu vào. */
function redactInput(v: DraftVariantsInput, r: (t: string) => string): DraftVariantsInput {
  const out: DraftVariantsInput = { type: v.type, variants: v.variants.map((x) => ({ label: r(x.label), ...(x.subject === undefined ? {} : { subject: r(x.subject) }), body: r(x.body) })) }
  if (v.title !== undefined) out.title = r(v.title)
  if (v.to !== undefined) out.to = r(v.to)
  if (v.platform !== undefined) out.platform = v.platform
  return out
}

export async function handleDraftsCall(d: { db: Db; projector: Pick<Projector, 'postCard'>; redact?: (botId: string) => Promise<(t: string) => string> },
  scope: string, m: DraftsCall): Promise<{ ok: true; text: string } | { ok: false; text: string }> {
  try {
    const [b] = await d.db.select({ spaceId: schema.bot.spaceId }).from(schema.bot).where(eq(schema.bot.id, m.botId))
    if (!b || `space:${b.spaceId}` !== scope) throw new HandError('DENIED', 'bot không thuộc runner này')
    if (!(await webPrivateTurn(d.db, m.botId, m.runId))) return { ok: false, text: DRAFTS_UNAVAILABLE }
    const first = checkDraftVariants(m.args)
    if (!first.ok) return bad(first.error)
    // Che bí mật trước rồi kiểm lại: che có thể làm chuỗi rỗng hoặc đổi độ dài.
    const checked = d.redact ? checkDraftVariants(redactInput(first.value, await d.redact(m.botId))) : first
    if (!checked.ok) return bad(checked.error)
    const card: DraftsCard = { kind: 'drafts', id: crypto.randomUUID(), ...checked.value, chosen: null, edited: {} }
    await d.projector.postCard(m.session ?? m.botId, m.runId, card as unknown as Record<string, unknown>)
    return { ok: true, text: `Shown ${card.variants.length} versions to the user. Wait for their pick.` }
  } catch (e) {
    const code = e instanceof HandError ? e.code : 'INTERNAL'
    return { ok: false, text: `[${code}] ${(e as Error).message}` }
  }
}
