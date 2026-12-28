import { eq, sql } from 'drizzle-orm'
import { buildRedactor, schema, secretValuesForBot, withKeys, type Db, type NamedValue, type Redactor } from '@aris/db'
import { HandError } from '../computers/hub.ts'
import type { BridgeResult } from '../computers/bridge-calls.ts'

export { buildRedactor, REDACT_MIN, withKeys, type NamedValue, type Redactor, type Region } from '@aris/db'

/** Chỉ cho test chứng minh bộ quét bắt được lỗi: tắt che một đường. */
export const REDACT_TEST_OFF = new Set<'user'>()

/** Bộ che theo bot, cache tới khi bí mật của space đổi. */
export class Redactors {
  private cache = new Map<string, { stamp: string; values: Redactor; bot: Redactor }>()
  constructor(private o: { db: Db; master: Buffer; ephemeral?: { stamp(): number; values(spaceId: string): NamedValue[] } }) {}

  private async spaceOf(botId: string): Promise<string> {
    const [b] = await this.o.db.select({ spaceId: schema.bot.spaceId }).from(schema.bot).where(eq(schema.bot.id, botId))
    if (!b) throw new HandError('NOT_FOUND', 'không tìm thấy bot')
    return b.spaceId
  }

  /** Dấu phiên bản bí mật của space: thêm, thay, xoá đều đổi dấu nên cache tự làm mới. */
  private async stampOf(spaceId: string): Promise<string> {
    const [r] = await this.o.db.select({ n: sql<number>`count(*)`, at: sql<string>`max(${schema.secret.createdAt})::text`, ids: sql<string>`md5(string_agg(${schema.secret.id}, ',' order by ${schema.secret.id}))` })
      .from(schema.secret).where(eq(schema.secret.spaceId, spaceId))
    return `${r?.n}:${r?.at}:${r?.ids}`
  }

  /** Che theo mọi bí mật của space cộng bí mật tạm của lượt: bot có thể đọc được giá trị của bí mật không cấp cho nó (vd tệp trên máy chung). */
  private async load(botId: string) { return this.loadSpace(await this.spaceOf(botId)) }

  private async loadSpace(spaceId: string) {
    const stamp = `${await this.stampOf(spaceId)}:${this.o.ephemeral?.stamp() ?? 0}`
    const hit = this.cache.get(spaceId)
    if (hit?.stamp === stamp) return hit
    const values = await this.o.db.transaction((tx) => secretValuesForBot(tx, this.o.master, { spaceId, botId: null }))
    const r = buildRedactor([...values, ...(this.o.ephemeral?.values(spaceId) ?? [])])
    const entry = { stamp, values: r, bot: withKeys(r) }
    this.cache.set(spaceId, entry)
    return entry
  }

  /** Chữ bot viết hay đọc được (output tool, tin trả lời, thẻ, tin gửi khách): giá trị đã lưu cộng khoá theo tiền tố. */
  /** NC6b: chữ tài liệu của một bộ space gửi model phụ (Thủ thư): che như forBot nhưng theo space, không cần bot. */
  async forSpace(spaceId: string): Promise<Redactor> { return (await this.loadSpace(spaceId)).bot }
  async forBot(botId: string): Promise<Redactor> { return (await this.load(botId)).bot }
  /** Tin người dùng tự gõ: chỉ che giá trị đã lưu. Người dán khoá vào chat là để đưa cho bot, nên không che theo tiền tố (spec NC3 mục 6). */
  async forUser(botId: string): Promise<Redactor> { return REDACT_TEST_OFF.has('user') ? (t: string) => t : (await this.load(botId)).values }

  /** Bí mật của space đổi: bỏ cache để lần sau đọc lại. */
  invalidate(): void { this.cache.clear(); this.gen++ }
  private gen = 0
  /** Phiên bản bộ che: đổi khi bí mật của space được báo đổi (invalidate) hay bí mật tạm của lượt đổi. Người giữ bộ che lâu so chuỗi này để lấy lại. */
  version(): string { return `${this.gen}:${this.o.ephemeral?.stamp() ?? 0}` }

  /** Bridge gọi `secrets.redact` ở tools/post-execute cho output của mọi tool. */
  async handleCall(scope: string, m: { callId: string; botId: string; args?: Record<string, unknown> }): Promise<BridgeResult> {
    try {
      const spaceId = await this.spaceOf(m.botId)
      if (`space:${spaceId}` !== scope) throw new HandError('DENIED', 'bot không thuộc runner này')
      const texts = m.args?.texts
      if (!Array.isArray(texts) || texts.some((x) => typeof x !== 'string')) throw new HandError('BAD_PARAMS', 'texts phải là mảng chuỗi')
      const r = await this.forBot(m.botId)
      return { type: 'computer.result', callId: m.callId, ok: true, text: JSON.stringify((texts as string[]).map((t) => r(t))) }
    } catch (e) {
      const code = e instanceof HandError ? e.code : 'INTERNAL'
      return { type: 'computer.result', callId: m.callId, ok: false, text: `[${code}] ${(e as Error).message}` }
    }
  }
}

export const isSecretsCall = (tool: string) => tool === 'secrets.redact'
