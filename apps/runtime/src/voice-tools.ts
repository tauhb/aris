// Tool giọng của bot (GĐ 6B): list_voices (đọc) và create_speech (tạo tệp mp3 gửi vào thread). Gọi hãng qua bộ lọc mạng của model;
// khoá chỉ mở trong runtime, không vào kết quả tool hay log. Không cần duyệt từng lần: chỉ tạo tệp trong chat, không gửi ra ngoài.
import { eq } from 'drizzle-orm'
import { modelEgressFromEnv, modelFetch } from '@aris/contracts/model-egress'
import { makeVoiceAdapter, VoiceError, type VoiceFetch, type VoiceInfo, type VoiceKind } from '@aris/contracts/voice'
import { MAX_FILE_BYTES, openVoiceKey, putFile, recordSpend, resolveBotVoice, schema, voiceKeysForBot, type Db, type VoiceCredentialRow } from '@aris/db'
import type { BridgeCall, BridgeResult } from './computers/bridge-calls.ts'
import type { Projector } from './projector.ts'
import { budgetBlocks } from './usage.ts'

export type VoiceCall = Omit<BridgeCall, 'tool'> & { tool: 'voice.list' | 'voice.speak' }
export const isVoiceCall = (tool: string): tool is VoiceCall['tool'] => tool === 'voice.list' || tool === 'voice.speak'

export const SPEECH_MAX_CHARS = 5000
export const SPEECH_TURN_MAX_CHARS = 20_000
export const NO_VOICE_KEY = 'Chưa có khoá giọng, nhờ quản trị thêm ở Cài đặt → Voice'
const KIND_LABEL: Record<VoiceKind, string> = { openai: 'OpenAI', elevenlabs: 'ElevenLabs', openai_compat: 'Tương thích OpenAI', fpt: 'FPT.AI' }

export interface VoiceToolDeps {
  db: Db; master: Buffer; projector: Pick<Projector, 'attachFile'>
  /** Chỉ test: thay lời gọi mạng tới hãng. Mặc định modelFetch theo ARIS_MODEL_INTERNAL_HOSTS. */
  fetch?: VoiceFetch
}

const egress = modelEgressFromEnv()
const defaultFetch = ((url: string, init: RequestInit, search?: string) => modelFetch(url, init as never, egress, search)) as unknown as VoiceFetch

const fail = (callId: string, text: string): BridgeResult => ({ type: 'computer.result', callId, ok: false, text })
const ok = (callId: string, text: string): BridgeResult => ({ type: 'computer.result', callId, ok: true, text })

/** Tên tệp an toàn, đuôi .mp3. */
export function speechFileName(raw: unknown, now = new Date()): string {
  // Ký tự điều khiển thành khoảng trắng (lọc theo mã, không dùng regex có ký tự điều khiển).
  const plain = typeof raw === 'string' ? [...raw.normalize('NFC')].map((c) => (c.charCodeAt(0) < 32 ? ' ' : c)).join('') : ''
  const base = plain.replace(/\.mp3$/i, '').replace(/[\\/:*?"<>|]+/g, '-').replace(/\s+/g, ' ').trim().slice(0, 80)
  if (base && base !== '.' && base !== '..') return `${base}.mp3`
  const p = (n: number) => String(n).padStart(2, '0')
  return `giong-noi-${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}.mp3`
}

/** Ký tự create_speech đã dùng theo lượt; dọn lượt cũ hơn 6 giờ mỗi lần ghi. */
export class TurnChars {
  private used = new Map<string, { n: number; at: number }>()
  get(runId: string): number { return this.used.get(runId)?.n ?? 0 }
  add(runId: string, n: number, now = Date.now()): void {
    for (const [k, v] of this.used) if (now - v.at > 6 * 3600_000) this.used.delete(k)
    this.used.set(runId, { n: this.get(runId) + n, at: now })
  }
}

export class VoiceTools {
  readonly chars = new TurnChars()
  constructor(private d: VoiceToolDeps) {}

  private adapter(c: VoiceCredentialRow) {
    return makeVoiceAdapter({
      kind: c.kind as VoiceKind, apiKey: openVoiceKey(this.d.master, c), baseUrl: c.baseUrl ?? undefined, voices: c.voices.map((v) => v.id),
      fetch: this.d.fetch ?? defaultFetch, timeoutMs: 60_000, fptWaitMs: 120_000,
    })
  }

  async handleCall(scope: string, m: VoiceCall): Promise<BridgeResult> {
    const [b] = await this.d.db.select({ spaceId: schema.bot.spaceId, orgId: schema.bot.orgId, ownerId: schema.bot.ownerId }).from(schema.bot).where(eq(schema.bot.id, m.botId))
    if (!b || `space:${b.spaceId}` !== scope) return fail(m.callId, '[DENIED] bot không thuộc runner này')
    const keys = (await voiceKeysForBot(this.d.db, m.botId)).filter((k) => k.canSpeak && k.voices.length)
    if (m.tool === 'voice.list') return this.list(m, keys)
    return this.speak(m, b, keys)
  }

  private async list(m: VoiceCall, keys: VoiceCredentialRow[]): Promise<BridgeResult> {
    if (!keys.length) return fail(m.callId, `[NO_VOICE] ${NO_VOICE_KEY}`)
    const cur = await resolveBotVoice(this.d.db, m.botId)
    const line = (k: VoiceCredentialRow, v: VoiceInfo) => {
      const extra = [v.language, v.gender, v.accent].filter(Boolean).join(', ')
      const mark = cur && cur.cred.id === k.id && cur.voiceId === v.id ? ' — giọng mặc định của bạn' : ''
      return `- ${v.name} (voice: "${v.id}", ${k.label} · ${KIND_LABEL[k.kind as VoiceKind]}${extra ? `, ${extra}` : ''})${mark}`
    }
    const lines = keys.flatMap((k) => k.voices.slice(0, 100).map((v) => line(k, v)))
    return ok(m.callId, `Giọng dùng được (truyền voice vào create_speech; bỏ trống là giọng mặc định):\n${lines.join('\n')}`)
  }

  /** Chọn giọng: tham số `voice` khớp id rồi tên (không phân biệt hoa thường); không có thì giọng của bot. */
  private async pick(m: VoiceCall, keys: VoiceCredentialRow[], want: unknown): Promise<{ cred: VoiceCredentialRow; voice: VoiceInfo } | string> {
    if (typeof want === 'string' && want.trim()) {
      const w = want.trim().toLowerCase()
      for (const by of [(v: VoiceInfo) => v.id.toLowerCase() === w, (v: VoiceInfo) => v.name.toLowerCase() === w]) {
        for (const k of keys) { const v = k.voices.find(by); if (v) return { cred: k, voice: v } }
      }
      return `[SPEECH_BAD_INPUT] Không có giọng "${want.trim().slice(0, 60)}". Gọi list_voices để xem giọng dùng được.`
    }
    const cur = await resolveBotVoice(this.d.db, m.botId)
    if (!cur) return keys.length ? '[SPEECH_BAD_INPUT] Bot chưa có giọng mặc định: truyền voice (gọi list_voices để xem).' : `[NO_VOICE] ${NO_VOICE_KEY}`
    return { cred: cur.cred, voice: cur.cred.voices.find((v) => v.id === cur.voiceId) ?? { id: cur.voiceId, name: cur.voiceId } }
  }

  private async speak(m: VoiceCall, b: { spaceId: string; orgId: string; ownerId: string }, keys: VoiceCredentialRow[]): Promise<BridgeResult> {
    const a = m.args ?? {}
    const text = typeof a.text === 'string' ? a.text.trim() : ''
    if (!text) return fail(m.callId, '[SPEECH_BAD_INPUT] thiếu text')
    if (text.length > SPEECH_MAX_CHARS) return fail(m.callId, `[SPEECH_BAD_INPUT] text tối đa ${SPEECH_MAX_CHARS.toLocaleString('vi-VN')} ký tự mỗi lần; chia thành nhiều tệp`)
    if (!keys.length && !(await resolveBotVoice(this.d.db, m.botId))) return fail(m.callId, `[NO_VOICE] ${NO_VOICE_KEY}`)
    const turn = m.runId ?? `bot:${m.botId}`
    const left = SPEECH_TURN_MAX_CHARS - this.chars.get(turn)
    if (text.length > left) return fail(m.callId, `[SPEECH_LIMIT] Mỗi lượt tạo tối đa ${SPEECH_TURN_MAX_CHARS.toLocaleString('vi-VN')} ký tự giọng nói; lượt này còn ${Math.max(0, left).toLocaleString('vi-VN')} ký tự.`)
    const p = await this.pick(m, keys, a.voice)
    if (typeof p === 'string') return fail(m.callId, p)
    // NC15b: chạm trần thì không gọi hãng giọng nói (giá tra theo loại khoá).
    if (await budgetBlocks(this.d.db, { orgId: b.orgId, botId: m.botId, runId: m.runId ?? null, model: p.cred.kind })) return fail(m.callId, '[BUDGET] Đã chạm trần chi tiêu.')
    // Giữ chỗ trước khi gọi: hai lời gọi song song trong một lượt không vượt trần.
    this.chars.add(turn, text.length)
    let audio: Buffer
    try {
      audio = (await this.adapter(p.cred).speak({ text, voiceId: p.voice.id, lang: 'vi-VN' })).audio
    } catch (e) {
      this.chars.add(turn, -text.length)
      const code = e instanceof VoiceError ? `${e.code}${e.status ? `/${e.status}` : ''}` : (e as Error)?.name
      console.error(`[voice] create_speech: khoá ${p.cred.id} (${p.cred.kind}) lỗi ${code}`)
      return fail(m.callId, `[SPEECH_ERROR] ${e instanceof VoiceError ? e.message : 'Không tạo được giọng nói'}. Thử lại sau hoặc chọn giọng khác.`)
    }
    // Hãng đã tính tiền: ghi sổ trước khi lưu tệp, lưu hay đăng lỗi vẫn còn sổ.
    await recordSpend(this.d.db, {
      orgId: b.orgId, spaceId: b.spaceId, botId: m.botId, runId: m.runId ?? null, kind: 'tts_create', model: p.cred.kind,
      inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, units: text.length, unit: 'char', userId: b.ownerId,
    })
    if (audio.length > MAX_FILE_BYTES) return fail(m.callId, '[SPEECH_ERROR] Tệp âm thanh quá lớn (trên 10 MB); chia văn bản ngắn hơn.')
    const name = speechFileName(a.filename)
    let meta: { id: string; name: string; mime: string; size: number }
    try {
      meta = await this.d.db.transaction((tx) => putFile(tx, this.d.master, { botId: m.botId, name, mime: 'audio/mpeg', data: audio, createdBy: null }))
    } catch (e) {
      console.error('[voice] create_speech: không lưu được tệp:', (e as Error).name)
      return fail(m.callId, '[SPEECH_ERROR] Không lưu được tệp âm thanh. Thử lại sau.')
    }
    // Tệp đã lưu: đăng thẻ lỗi thì báo đã tạo (không để bot gọi lại, tốn tiền lần nữa).
    try {
      await this.d.projector.attachFile(m.session ?? m.botId, m.runId, { fileId: meta.id, name: meta.name, mime: meta.mime, size: meta.size })
    } catch (e) { console.error('[voice] create_speech: không đăng được thẻ tệp:', (e as Error).name) }
    return ok(m.callId, `Đã gửi tệp "${meta.name}" vào chat (${text.length.toLocaleString('vi-VN')} ký tự, giọng ${p.voice.name}). Không cần đọc lại nội dung.`)
  }
}

