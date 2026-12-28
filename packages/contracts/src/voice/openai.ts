import { call, extOf, readAudio, readJson } from './http.ts'
import { langCode, VoiceError, type AdapterOptions, type VoiceAdapter, type VoiceInfo } from './types.ts'

export const OPENAI_BASE = 'https://api.openai.com'
const OPENAI_TTS = 'gpt-4o-mini-tts'
const OPENAI_STT = 'gpt-4o-mini-transcribe'
/** Server tương thích thường nhận tên model cũ của OpenAI. */
const COMPAT_TTS = 'tts-1'
const COMPAT_STT = 'whisper-1'

/** Giọng cố định của OpenAI (gpt-4o-mini-tts); đều đọc được tiếng Việt. */
export const OPENAI_VOICES: VoiceInfo[] = ['alloy', 'ash', 'ballad', 'coral', 'echo', 'fable', 'nova', 'onyx', 'sage', 'shimmer', 'verse', 'marin', 'cedar']
  .map((id) => ({ id, name: id[0]!.toUpperCase() + id.slice(1) }))

/** Bỏ dấu / cuối và /v1 nếu người dùng dán kèm. */
export function compatBase(raw: string): string {
  return raw.replace(/\/+$/, '').replace(/\/v1$/, '')
}

export function openaiAdapter(o: AdapterOptions): VoiceAdapter {
  const compat = o.kind === 'openai_compat'
  if (compat && !o.baseUrl) throw new VoiceError('BAD_INPUT')
  const base = compat ? compatBase(o.baseUrl!) : OPENAI_BASE
  const t = o.timeoutMs ?? 20_000
  const auth = { authorization: `Bearer ${o.apiKey}` }

  const userVoices = (): VoiceInfo[] => (o.voices ?? []).map((v) => v.trim()).filter(Boolean).map((id) => ({ id, name: id }))

  return {
    kind: o.kind,
    canListen: true,
    async listVoices() {
      if (!compat) return OPENAI_VOICES
      try {
        const res = await call(o.fetch, `${base}/v1/audio/voices`, { headers: auth }, t)
        const j = await readJson<{ voices?: Array<string | { id?: string; voice_id?: string; name?: string }> }>(res)
        const list = (j.voices ?? []).map((v) => typeof v === 'string' ? { id: v, name: v } : { id: v.id ?? v.voice_id ?? '', name: v.name ?? v.id ?? v.voice_id ?? '' })
          .filter((v) => v.id).slice(0, 500)
        if (list.length) return list
      } catch (e) {
        if (e instanceof VoiceError && (e.code === 'AUTH' || e.code === 'BLOCKED')) throw e
      }
      return userVoices()
    },
    async speak({ text, voiceId }) {
      const res = await call(o.fetch, `${base}/v1/audio/speech`, {
        method: 'POST', headers: { ...auth, 'content-type': 'application/json' },
        body: JSON.stringify({ model: compat ? COMPAT_TTS : OPENAI_TTS, voice: voiceId, input: text, response_format: 'mp3' }),
      }, t)
      return { audio: await readAudio(res), mime: 'audio/mpeg' }
    },
    async transcribe({ audio, mime, lang }) {
      const form = new FormData()
      form.set('file', new Blob([new Uint8Array(audio)], { type: mime }), `ghi-am.${extOf(mime)}`)
      form.set('model', compat ? COMPAT_STT : OPENAI_STT)
      form.set('language', langCode(lang))
      form.set('response_format', 'json')
      const res = await call(o.fetch, `${base}/v1/audio/transcriptions`, { method: 'POST', headers: auth, body: form }, t)
      const j = await readJson<{ text?: string }>(res)
      return (j.text ?? '').trim()
    },
    async check() {
      try {
        await (await call(o.fetch, `${base}/v1/models`, { headers: auth }, t)).body?.cancel()
      } catch (e) {
        // Server tương thích có thể không có /v1/models: chỉ khoá sai mới là lỗi.
        if (compat && e instanceof VoiceError && e.code === 'BAD_INPUT' && e.status === 404) return
        throw e
      }
    },
  }
}
