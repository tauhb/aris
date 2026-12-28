// GĐ 6B: âm thanh đi thẳng qua HTTP (RPC không trả nhị phân). Xác thực bằng phiên như /api/files.
import { and, eq } from 'drizzle-orm'
import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { chunkText, speakableText } from '@aris/contracts/speech-text'
import { VoiceError } from '@aris/contracts/voice'
import {
  checkBudget, readMessage, resolveBotVoice, resolveSttKey, schema, voiceCacheGet, voiceCacheKey, voiceCachePut, voiceKeyUsableByBot, voicePrefOf, withTenant,
  type Tenant, type VoiceCredentialRow,
} from '@aris/db'
import type { AppDeps } from '../app.ts'
import { adapterOf, freshVoices, logVoiceError, recordVoiceUsage, sttBotOf } from './service.ts'

export const READ_PART_CHARS = 1000
/** Web ghi âm tối đa 60 giây ở 32 kbps (≈ 240 KB); trần 2 MB đủ cho trình duyệt bỏ qua bitrate (Safari AAC 128 kbps ≈ 1 MB/phút). */
export const STT_MAX_BYTES = 2 * 1024 * 1024
/** Số giây ghi sổ không tin hẳn số trình duyệt khai: lấy số lớn hơn giữa số khai và số ước từ dung lượng ở 128 kbps. */
export const sttSecondsOf = (declared: number, bytes: number) => Math.ceil(Math.max(Number.isFinite(declared) ? Math.min(60, Math.max(0, declared)) : 0, bytes / 16_000))
export const PREVIEW_TEXT = 'Xin chào, đây là giọng đọc thử của aris.'

const audioHeaders = (n: number, extra: Record<string, string> = {}) => ({
  'content-type': 'audio/mpeg', 'content-length': String(n), 'x-content-type-options': 'nosniff', 'cache-control': 'private, no-store',
  'content-security-policy': "sandbox; default-src 'none'", 'cross-origin-resource-policy': 'same-origin', ...extra,
})

const BUDGET_MESSAGE = 'Đã chạm trần chi tiêu.'
class BudgetStop extends Error {}

export function voiceRoutes(deps: AppDeps): Hono {
  const app = new Hono()
  /** NC15b: true khi đã chạm trần (giọng chưa có giá không bị chặn: đổi theo anh 25/11/2026). Không kiểm được thì chặn. */
  const budgetBlocked = async (p: { orgId: string; botId: string | null; userId: string; cred: Pick<VoiceCredentialRow, 'kind'> }) => {
    try { return !(await checkBudget(deps.systemDb, { orgId: p.orgId, botId: p.botId || null, userId: p.userId, model: p.cred.kind })).ok } catch { return true }
  }
  async function who(c: Context): Promise<(Tenant & { role: 'owner' | 'admin' | 'member' }) | null> {
    const s = await deps.auth.api.getSession({ headers: c.req.raw.headers })
    if (!s) return null
    const [m] = await deps.systemDb.select().from(schema.member).where(eq(schema.member.userId, s.user.id))
    return m ? { userId: s.user.id, orgId: m.organizationId, role: m.role as 'owner' | 'admin' | 'member' } : null
  }
  const providerError = (c: Context, cred: Pick<VoiceCredentialRow, 'id' | 'kind'>, where: string, e: unknown) => {
    if (e instanceof BudgetStop) return c.json({ message: BUDGET_MESSAGE }, 402)
    logVoiceError(where, cred, e)
    return c.json({ code: e instanceof VoiceError ? e.code : 'UPSTREAM' }, 502)
  }

  /** Tổng hợp một đoạn, có lưu tạm 30 ngày; chỉ lời gọi hãng thật mới ghi sổ. */
  async function speakCached(p: { cred: VoiceCredentialRow; voiceId: string; text: string; orgId: string; usage: { spaceId: string; botId: string; userId: string } }) {
    const key = voiceCacheKey({ kind: p.cred.kind, credentialId: p.cred.id, voiceId: p.voiceId, text: p.text })
    const hit = await voiceCacheGet(deps.systemDb, deps.env.masterKey, key)
    if (hit) return { audio: hit.audio, cached: true }
    if (await budgetBlocked({ orgId: p.orgId, botId: p.usage.botId, userId: p.usage.userId, cred: p.cred })) throw new BudgetStop()
    const out = await adapterOf(deps, p.cred).speak({ text: p.text, voiceId: p.voiceId, lang: 'vi-VN' })
    // Hãng đã tính tiền: ghi sổ trước; lưu tạm lỗi thì vẫn trả âm thanh.
    await recordVoiceUsage(deps.systemDb, { orgId: p.orgId, ...p.usage, kind: 'tts_read', credential: p.cred, units: p.text.length })
    try {
      await voiceCachePut(deps.systemDb, deps.env.masterKey, { key, orgId: p.orgId, audio: out.audio, mime: out.mime })
    } catch (e) { console.error(`[voice] không ghi được lưu tạm: ${(e as Error).name}`) }
    return { audio: out.audio, cached: false }
  }

  // Đọc to một đoạn của tin bot bằng giọng của bot. 409 BROWSER: người dùng chọn giọng trình duyệt hoặc bot không có giọng.
  app.get('/read', async (c) => {
    const t = await who(c)
    if (!t) return c.json({ message: 'Chưa đăng nhập' }, 401)
    const messageId = c.req.query('messageId') ?? ''
    const part = Number(c.req.query('part') ?? '0')
    if (!messageId || !Number.isInteger(part) || part < 0) return c.json({ message: 'Thiếu tin' }, 400)
    const pref = await withTenant(deps.appDb, t, (tx) => voicePrefOf(tx, t.userId))
    if (pref.readWith === 'browser') return c.json({ code: 'BROWSER' }, 409)
    // Đọc tin qua RLS: người không thấy thread thì không thấy tin.
    const m = await withTenant(deps.appDb, t, (tx) => readMessage(tx, deps.env.masterKey, messageId))
    if (!m || m.role !== 'bot') return c.json({ message: 'Không tìm thấy tin' }, 404)
    const [row] = await deps.systemDb.select({ threadId: schema.message.threadId, spaceId: schema.message.spaceId, sealed: schema.message.sealed }).from(schema.message).where(eq(schema.message.id, messageId))
    // Trò chuyện mật không đọc to: chữ sẽ đi tới hãng giọng nói và nằm lại trong lưu tạm.
    if (row?.sealed) return c.json({ message: 'Không tìm thấy tin' }, 404)
    // Bot nói tin: bot của lượt (nhóm), không có lượt thì bot của thread.
    let botId: string | null = null
    if (m.runId) botId = (await deps.systemDb.select({ botId: schema.run.botId }).from(schema.run).where(eq(schema.run.id, m.runId)))[0]?.botId ?? null
    if (!botId && row) botId = (await deps.systemDb.select({ botId: schema.thread.botId }).from(schema.thread).where(eq(schema.thread.id, row.threadId)))[0]?.botId ?? null
    if (!botId || !row) return c.json({ code: 'BROWSER' }, 409)
    const voice = await resolveBotVoice(deps.systemDb, botId)
    if (!voice) return c.json({ code: 'BROWSER' }, 409)
    const text = m.blocks.filter((b) => b.type === 'text').map((b) => (b as { text: string }).text).join('\n')
    const parts = chunkText(speakableText(text), READ_PART_CHARS)
    if (part >= parts.length) return c.json({ message: 'Hết đoạn' }, 404)
    try {
      const out = await speakCached({ cred: voice.cred, voiceId: voice.voiceId, text: parts[part]!, orgId: t.orgId, usage: { spaceId: row.spaceId, botId, userId: t.userId } })
      return new Response(new Uint8Array(out.audio), { headers: audioHeaders(out.audio.length, { 'x-parts': String(parts.length) }) })
    } catch (e) { return providerError(c, voice.cred, 'read', e) }
  })

  // Nghe thử một giọng. Có botId (ngăn bot): khoá phải dùng được cho bot người gọi thấy. Không có botId (chọn giọng mặc định
  // của khoá): khoá phải là khoá người gọi thấy (RLS: khoá công ty, khoá riêng của chính mình); sổ ghi vào space cá nhân, không gắn bot.
  app.get('/preview', async (c) => {
    const t = await who(c)
    if (!t) return c.json({ message: 'Chưa đăng nhập' }, 401)
    const botId = c.req.query('botId') ?? '', credentialId = c.req.query('credentialId') ?? '', voiceId = c.req.query('voiceId') ?? ''
    let cred: VoiceCredentialRow | null = null
    let usage: { spaceId: string; botId: string; userId: string }
    if (botId) {
      const [b] = await withTenant(deps.appDb, t, (tx) => tx.select({ id: schema.bot.id, spaceId: schema.bot.spaceId }).from(schema.bot).where(eq(schema.bot.id, botId)))
      if (!b) return c.json({ message: 'Không tìm thấy bot' }, 404)
      cred = await voiceKeyUsableByBot(deps.systemDb, b.id, credentialId)
      usage = { spaceId: b.spaceId, botId: b.id, userId: t.userId }
    } else {
      cred = (await withTenant(deps.appDb, t, (tx) => tx.select().from(schema.voiceCredential).where(eq(schema.voiceCredential.id, credentialId))))[0] ?? null
      const [sp] = await deps.systemDb.select({ id: schema.space.id }).from(schema.space)
        .where(and(eq(schema.space.ownerId, t.userId), eq(schema.space.isPersonal, true), eq(schema.space.orgId, t.orgId)))
      if (!sp) return c.json({ message: 'Tài khoản chưa có space cá nhân' }, 404)
      usage = { spaceId: sp.id, botId: '', userId: t.userId }
    }
    if (!cred || !cred.canSpeak || !(await freshVoices(deps, cred)).some((v) => v.id === voiceId)) return c.json({ message: 'Không có giọng này' }, 404)
    try {
      const out = await speakCached({ cred, voiceId, text: PREVIEW_TEXT, orgId: t.orgId, usage })
      return new Response(new Uint8Array(out.audio), { headers: audioHeaders(out.audio.length) })
    } catch (e) { return providerError(c, cred, 'preview', e) }
  })

  // Nhận giọng: âm thanh xử lý trong bộ nhớ rồi bỏ, không lưu. Giới hạn thân trước khi đọc form.
  app.post('/transcribe', bodyLimit({ maxSize: STT_MAX_BYTES + 64 * 1024, onError: (c) => c.json({ message: 'Ghi âm quá dài' }, 413) }), async (c) => {
    const t = await who(c)
    if (!t) return c.json({ message: 'Chưa đăng nhập' }, 401)
    const pref = await withTenant(deps.appDb, t, (tx) => voicePrefOf(tx, t.userId))
    const cred = await resolveSttKey(deps.systemDb, t, pref.sttWith)
    if (!cred) return c.json({ code: 'BROWSER' }, 409)
    const form = await c.req.formData().catch(() => null)
    const f = form?.get('audio')
    if (!(f instanceof File) || !f.size) return c.json({ message: 'Thiếu ghi âm' }, 400)
    if (f.size > STT_MAX_BYTES) return c.json({ message: 'Ghi âm quá dài' }, 413)
    const mime = /^audio\/[a-z0-9.+-]+(;[ a-z0-9=.+-]*)?$/i.test(f.type) ? f.type : 'audio/webm'
    const lang = form!.get('lang') === 'en-US' ? 'en-US' : pref.sttLang
    const seconds = sttSecondsOf(Number(form!.get('seconds')), f.size)
    const bot = await sttBotOf({ deps, tenant: t, user: { id: t.userId }, orgId: t.orgId, role: t.role }, { botId: String(form!.get('botId') ?? '') || undefined, groupId: String(form!.get('groupId') ?? '') || undefined })
    if (!bot) return c.json({ message: 'Không tìm thấy bot' }, 404)
    const adapter = adapterOf(deps, cred)
    if (!adapter.transcribe) return c.json({ code: 'BROWSER' }, 409)
    if (await budgetBlocked({ orgId: t.orgId, botId: bot.id, userId: t.userId, cred })) return c.json({ message: BUDGET_MESSAGE }, 402)
    try {
      const text = await adapter.transcribe({ audio: Buffer.from(await f.arrayBuffer()), mime, lang })
      await recordVoiceUsage(deps.systemDb, { orgId: t.orgId, spaceId: bot.spaceId, botId: bot.id, kind: 'stt', credential: cred, units: seconds, userId: t.userId })
      return c.json({ text })
    } catch (e) { return providerError(c, cred, 'transcribe', e) }
  })
  return app
}
