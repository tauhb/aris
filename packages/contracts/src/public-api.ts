// NC11: hợp đồng công khai của /v1 (API, CLI, MCP và widget NC8 dùng chung). Chỉ thêm, không bỏ hay đổi nghĩa trường.
import { z } from 'zod'

export const API_KEY_LEVELS = ['read', 'run', 'manage'] as const
export type ApiKeyLevel = typeof API_KEY_LEVELS[number]
export const ApiKeyLevelZ = z.enum(API_KEY_LEVELS)
export const levelAllows = (have: ApiKeyLevel, need: ApiKeyLevel) => API_KEY_LEVELS.indexOf(have) >= API_KEY_LEVELS.indexOf(need)

export const API_KEY_PREFIX = 'aris_'
/** aris_<prefix 8>_<32 byte base64url = 43 ký tự>. */
export const API_KEY_RE = /^aris_([A-Za-z0-9]{8})_([A-Za-z0-9_-]{43})$/
export const API_KEY_EXPIRY_DAYS = [30, 90, 365] as const
export const API_KEY_MAX_ACTIVE = 20
export const UNAUTHORIZED_MESSAGE = 'Khoá API không hợp lệ, đã hết hạn hoặc đã bị thu hồi.'

export const PUBLIC_ERROR_STATUS = {
  bad_request: 400, unauthorized: 401, forbidden: 403, not_found: 404, conflict: 409, bot_unsupported: 409,
  team_partial: 409, model_unmatched: 409, busy: 409, too_large: 413, rate_limited: 429, internal: 500,
} as const
export type PublicErrorCode = keyof typeof PUBLIC_ERROR_STATUS
export const PublicError = z.object({ error: z.object({ code: z.string(), message: z.string() }) })

export const PublicRunStatus = z.enum(['queued', 'running', 'needs_input', 'completed', 'failed', 'cancelled'])
export type PublicRunStatusT = z.infer<typeof PublicRunStatus>
export const TERMINAL_STATUSES: readonly PublicRunStatusT[] = ['completed', 'failed', 'cancelled']
export const WaitingKindPublic = z.enum(['approval', 'question', 'secret', 'connect', 'budget', 'other'])
export const PublicRun = z.object({
  runId: z.string(), conversationId: z.string(), botId: z.string(), status: PublicRunStatus,
  output: z.string().nullable(), error: z.string().nullable(),
  waiting: z.object({ kind: WaitingKindPublic, actionUrl: z.string() }).nullable(),
  createdAt: z.string(), endedAt: z.string().nullable(),
})
export type PublicRunT = z.infer<typeof PublicRun>

export const PublicEvent = z.discriminatedUnion('event', [
  z.object({ event: z.literal('run.started'), data: z.object({ runId: z.string() }) }),
  z.object({ event: z.literal('message.delta'), data: z.object({ runId: z.string(), text: z.string() }) }),
  z.object({ event: z.literal('message.completed'), data: z.object({ runId: z.string(), messageId: z.string(), text: z.string() }) }),
  z.object({ event: z.literal('run.needs_input'), data: z.object({ runId: z.string(), kind: WaitingKindPublic, actionUrl: z.string() }) }),
  z.object({ event: z.literal('run.completed'), data: z.object({ runId: z.string(), output: z.string() }) }),
  z.object({ event: z.literal('run.failed'), data: z.object({ runId: z.string(), error: z.string() }) }),
  z.object({ event: z.literal('run.cancelled'), data: z.object({ runId: z.string() }) }),
])
export type PublicEventT = z.infer<typeof PublicEvent>
export const TERMINAL_EVENTS = ['run.completed', 'run.failed', 'run.cancelled'] as const

/** Một sự kiện SSE: `data` là JSON một dòng (JSON.stringify không bao giờ có xuống dòng thật). `id` chuỗi: con trỏ ghép của widget (NC8). */
export function encodeSse(e: { id?: number | string; event: string; data: unknown }): string {
  return `${e.id != null ? `id: ${e.id}\n` : ''}event: ${e.event}\ndata: ${JSON.stringify(e.data)}\n\n`
}

/** Đọc SSE theo từng mẩu; bỏ dòng chú thích (`: ping`). */
export class SseParser {
  private buf = ''
  push(chunk: string): Array<{ id: number | null; event: string; data: string }> {
    this.buf += chunk
    const out: Array<{ id: number | null; event: string; data: string }> = []
    for (let i = this.buf.indexOf('\n\n'); i >= 0; i = this.buf.indexOf('\n\n')) {
      const block = this.buf.slice(0, i); this.buf = this.buf.slice(i + 2)
      let id: number | null = null, event = 'message'; const data: string[] = []
      for (const line of block.split('\n')) {
        if (!line || line.startsWith(':')) continue
        const c = line.indexOf(':'); const k = c < 0 ? line : line.slice(0, c); const v = c < 0 ? '' : line.slice(c + 1).replace(/^ /, '')
        if (k === 'id') id = Number(v); else if (k === 'event') event = v; else if (k === 'data') data.push(v)
      }
      if (data.length) out.push({ id, event, data: data.join('\n') })
    }
    return out
  }
}

const ModelRefZ = z.object({ credentialId: z.string().min(1).max(64), modelId: z.string().min(1).max(120) }).strict()
const Mascot = z.string().min(1).max(40)
export const RunCreate = z.object({ input: z.string().trim().min(1).max(20_000), conversationId: z.string().min(1).max(64).optional(), clientNonce: z.string().min(1).max(64).optional() }).strict()
export const BotCreate = z.object({ name: z.string().trim().min(1).max(60), mascot: Mascot.optional(), description: z.string().max(200).optional(), instructions: z.string().max(20_000).optional(), model: ModelRefZ.optional() }).strict()
export const BotUpdate = z.object({ name: z.string().trim().min(1).max(60).optional(), mascot: Mascot.optional(), description: z.string().max(200).optional(), instructions: z.string().max(20_000).optional(), thinking: z.string().max(20).nullable().optional(), model: ModelRefZ.optional() }).strict()
export const ChannelUpdate = z.object({ defaultBotId: z.string().min(1).max(64).nullable() }).strict()
// Tiêu đề 500 và ghi chú 2000 khớp MEMORY_LIMITS của packages/db/src/memory.ts.
export const TaskCreate = z.object({ botId: z.string().min(1).max(64), title: z.string().trim().min(1).max(500), note: z.string().max(2000).optional() }).strict()
export const TaskUpdate = z.object({ botId: z.string().min(1).max(64), title: z.string().trim().min(1).max(500).optional(), note: z.string().max(2000).nullable().optional(), state: z.enum(['open', 'done']).optional() }).strict()
export const TeamApply = z.object({ file: z.string().min(1).max(4 * 1024 * 1024), dryRun: z.boolean().default(false) }).strict()
