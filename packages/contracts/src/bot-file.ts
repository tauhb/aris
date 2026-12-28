import { ApprovalMode } from './bot-spec.ts'
import { z } from 'zod'
import { Mascot, Thinking } from './models.ts'

/**
 * Tệp bot `.aris.json`: cấu hình để chuyển bot sang space hoặc tổ chức khác.
 * Không bao giờ chứa bí mật, khoá API, id nội bộ hay lịch sử; mọi object .strict() nên trường lạ làm tệp hỏng.
 */
export const BOT_FILE_FORMAT = 'aris.bot'
export const BOT_FILE_VERSION = 1
export const BOT_FILE_MAX_BYTES = 1024 * 1024
/** Trần chuỗi ở RPC: rộng hơn 1 MB để tệp quá cỡ nhận câu tiếng Việt của parseBotFile, không phải lỗi kiểm đầu vào. */
export const BOT_FILE_TRANSPORT_MAX = 4 * 1024 * 1024

/** Chỉ lịch giờ, một lần và theo dõi; webhook và GitHub gắn với khoá, kho riêng nên không vào tệp. */
export const Trigger = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('schedule'), every: z.enum(['hour', 'day', 'weekday', 'week', 'month', 'minutes', 'cron']), at: z.string().max(5).optional(),
    weekday: z.number().int().min(0).max(6).optional(), day: z.number().int().min(1).max(31).optional(), minutes: z.number().int().min(1).max(1440).optional(), cron: z.string().max(100).optional(),
  }).strict(),
  z.object({ kind: z.literal('once'), at: z.string().max(40) }).strict(),
  z.object({ kind: z.literal('watch'), source: z.enum(['file', 'command', 'url']), target: z.string().min(1).max(2000), selector: z.string().max(500).optional(), intervalMin: z.number().int().min(1).max(1440) }).strict(),
])

export const BotFile = z.object({
  format: z.literal(BOT_FILE_FORMAT),
  version: z.literal(BOT_FILE_VERSION),
  exportedAt: z.string().datetime(),
  bot: z.object({
    name: z.string().trim().min(1).max(60), mascot: Mascot, description: z.string().max(200), instructions: z.string().max(20_000),
    thinking: Thinking, approvalMode: ApprovalMode, disabledTools: z.array(z.string().regex(/^[a-z][a-z0-9_]{0,63}$/)).max(100),
  }).strict(),
  /** Model nhận theo host của base URL nhà cung cấp và tên model, không theo id nhà cung cấp. */
  models: z.array(z.object({ provider: z.string().min(1).max(200), model: z.string().min(1).max(200) }).strict()).max(5),
  skills: z.array(z.object({ name: z.string().max(64).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/), description: z.string().max(300), content: z.string().min(1).max(20_000) }).strict()).max(50),
  routines: z.array(z.object({
    name: z.string().trim().min(1).max(200), schedule: Trigger, instruction: z.string().min(1).max(64 * 1024), timezone: z.string().min(1).max(100), notify: z.enum(['always', 'when_new']),
  }).strict()).max(50),
  /** Chỉ có khi người export chọn kèm ghi chú. */
  memory: z.array(z.object({ text: z.string().min(1).max(500) }).strict()).max(500).optional(),
}).strict()
export type BotFileT = z.infer<typeof BotFile>

export function parseBotFile(text: string): { ok: true; file: BotFileT } | { ok: false; error: string } {
  if (new TextEncoder().encode(text).length > BOT_FILE_MAX_BYTES) return { ok: false, error: 'Tệp quá 1 MB.' }
  let raw: unknown
  try { raw = JSON.parse(text) } catch { return { ok: false, error: 'Tệp không phải JSON hợp lệ.' } }
  const head = raw as { format?: unknown; version?: unknown } | null
  if (!head || typeof head !== 'object' || head.format !== BOT_FILE_FORMAT) return { ok: false, error: 'Đây không phải tệp bot của aris.' }
  if (head.version !== BOT_FILE_VERSION) return { ok: false, error: `Tệp bot bản ${String(head.version)} chưa đọc được, aris đọc bản ${BOT_FILE_VERSION}.` }
  const r = BotFile.safeParse(raw)
  if (!r.success) return { ok: false, error: `Tệp bot không đúng định dạng ở trường ${r.error.issues[0]!.path.join('.')}.` }
  return { ok: true, file: r.data }
}

/** Tên tệp không dấu: 'Tín' → 'tin.aris.json'. */
export function botFileName(name: string): string {
  const slug = name.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[đĐ]/g, 'd').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '')
  return `${slug || 'bot'}.aris.json`
}
