import { call, extOf, readAudio, readJson } from './http.ts'
import { langCode, type AdapterOptions, type VoiceAdapter, type VoiceInfo } from './types.ts'

export const ELEVENLABS_BASE = 'https://api.elevenlabs.io'
/** Model đọc có tiếng Việt, tối đa 10.000 ký tự mỗi lần (đoạn của aris ≤ 5.000). */
export const ELEVENLABS_TTS = 'eleven_v4'
export const ELEVENLABS_STT = 'scribe_v2'

interface ElVoice { voice_id?: string; name?: string; category?: string; is_owner?: boolean; labels?: Record<string, string | undefined>; verified_languages?: Array<{ language?: string }> }

export function elevenlabsAdapter(o: AdapterOptions): VoiceAdapter {
  const t = o.timeoutMs ?? 20_000
  const auth = { 'xi-api-key': o.apiKey }
  const listVoices = async (): Promise<VoiceInfo[]> => {
    const res = await call(o.fetch, `${ELEVENLABS_BASE}/v1/voices`, { headers: auth }, t)
    const j = await readJson<{ voices?: ElVoice[] }>(res)
    return (j.voices ?? []).filter((v) => v.voice_id).slice(0, 500).map((v) => ({
      id: v.voice_id!, name: v.name ?? v.voice_id!,
      ...(v.labels?.language ?? v.verified_languages?.[0]?.language ? { language: v.labels?.language ?? v.verified_languages?.[0]?.language } : {}),
      ...(v.labels?.gender ? { gender: v.labels.gender } : {}),
      ...(v.labels?.accent ? { accent: v.labels.accent } : {}),
      // Giọng của chính tài khoản: do tài khoản sở hữu (nhân bản, tự thiết kế). Giọng thêm từ Voice Library cũng có category
      // 'professional' nhưng is_owner false, nên không tính.
      ...(v.is_owner === true || v.category === 'cloned' || v.category === 'generated' ? { own: true } : {}),
    }))
  }
  return {
    kind: 'elevenlabs',
    canListen: true,
    listVoices,
    async speak({ text, voiceId, lang }) {
      const res = await call(o.fetch, `${ELEVENLABS_BASE}/v1/text-to-speech/${encodeURIComponent(voiceId)}`, {
        method: 'POST', headers: { ...auth, 'content-type': 'application/json', accept: 'audio/mpeg' },
        body: JSON.stringify({ text, model_id: ELEVENLABS_TTS, language_code: langCode(lang) }),
      }, t, 'output_format=mp3_44100_128')
      return { audio: await readAudio(res), mime: 'audio/mpeg' }
    },
    async transcribe({ audio, mime, lang }) {
      const form = new FormData()
      form.set('file', new Blob([new Uint8Array(audio)], { type: mime }), `ghi-am.${extOf(mime)}`)
      form.set('model_id', ELEVENLABS_STT)
      form.set('language_code', langCode(lang))
      const res = await call(o.fetch, `${ELEVENLABS_BASE}/v1/speech-to-text`, { method: 'POST', headers: auth, body: form }, t)
      const j = await readJson<{ text?: string }>(res)
      return (j.text ?? '').trim()
    },
    async check() { await listVoices() },
  }
}
