// Tool trang App (NC8b): list_apps, read_app đọc trang của chính bot trong space. publish_app cần đọc tệp trên máy bot nên chạy ở computers/bridge-calls.ts.
import { and, eq } from 'drizzle-orm'
import { listPages, schema, type Db } from '@aris/db'
import type { BridgeCall, BridgeResult } from './computers/bridge-calls.ts'

export type AppCall = Omit<BridgeCall, 'tool'> & { tool: 'app.list' | 'app.read' }
export const isAppCall = (tool: string): tool is AppCall['tool'] => tool === 'app.list' || tool === 'app.read'

/** HTML trả cho bot tối đa chừng này byte UTF-8; dài hơn thì cắt và báo truncated. */
export const READ_APP_MAX_BYTES = 200_000

export class AppTools {
  constructor(private d: { db: Db }) {}

  async handleCall(scope: string, m: AppCall): Promise<BridgeResult> {
    const fail = (code: string, text: string): BridgeResult => ({ type: 'computer.result', callId: m.callId, ok: false, text: `[${code}] ${text}` })
    try {
      const [b] = await this.d.db.select({ spaceId: schema.bot.spaceId }).from(schema.bot).where(eq(schema.bot.id, m.botId))
      if (!b || `space:${b.spaceId}` !== scope) return fail('DENIED', 'bot không thuộc runner này')
      const ok = (v: unknown): BridgeResult => ({ type: 'computer.result', callId: m.callId, ok: true, text: JSON.stringify(v) })
      const rows = await this.d.db.transaction((tx) => listPages(tx, b.spaceId, { botId: m.botId }))
      if (m.tool === 'app.list') return ok(rows.map((r) => ({ slug: r.page.slug, title: r.page.title, version: r.latestN, public: !!r.page.publicKey })))
      const a = m.args ?? {}
      const slug = typeof a.slug === 'string' ? a.slug : ''
      if (!slug) return fail('BAD_ARGS', 'thiếu slug')
      const row = rows.find((r) => r.page.slug === slug)
      if (!row) return fail('NOT_FOUND', `Không có trang "${slug}".`)
      const want = typeof a.version === 'number' && Number.isInteger(a.version) && a.version > 0 ? a.version : null
      const cond = want === null ? eq(schema.appVersion.id, row.page.latestVersionId ?? '') : and(eq(schema.appVersion.pageId, row.page.id), eq(schema.appVersion.n, want))
      const [v] = await this.d.db.select({ n: schema.appVersion.n, html: schema.appVersion.html }).from(schema.appVersion).where(cond)
      if (!v) return fail('NOT_FOUND', want === null ? 'Trang chưa có bản nào.' : `Không có bản ${want} (chỉ giữ 20 bản gần nhất).`)
      const bytes = Buffer.from(v.html, 'utf8')
      const truncated = bytes.length > READ_APP_MAX_BYTES
      // Cắt theo byte nhưng không xé giữa một ký tự: lùi tới đầu ký tự (byte không phải 10xxxxxx).
      let end = Math.min(bytes.length, READ_APP_MAX_BYTES)
      if (truncated) while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end--
      return ok({ slug, version: v.n, html: truncated ? bytes.subarray(0, end).toString('utf8') : v.html, ...(truncated ? { truncated: true } : {}) })
    } catch (e) {
      console.warn(`[app-pages] ${m.tool} lỗi ${(e as Error).name}`)
      return fail('INTERNAL', 'Đọc trang App lỗi, thử lại sau.')
    }
  }
}
