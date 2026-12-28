import { call, readAudio, readJson } from './http.ts'
import { VoiceError, type AdapterOptions, type VoiceAdapter, type VoiceInfo } from './types.ts'

export const FPT_TTS_URL = 'https://api.fpt.ai/hmi/tts/v5'

/** Giọng của FPT.AI TTS v5 (tài liệu công khai, 11/2026). */
export const FPT_VOICES: VoiceInfo[] = [
  { id: 'banmai', name: 'Ban Mai', language: 'vi', gender: 'female', accent: 'Bắc' },
  { id: 'thuminh', name: 'Thu Minh', language: 'vi', gender: 'female', accent: 'Bắc' },
  { id: 'leminh', name: 'Lê Minh', language: 'vi', gender: 'male', accent: 'Bắc' },
  { id: 'myan', name: 'Mỹ An', language: 'vi', gender: 'female', accent: 'Trung' },
  { id: 'giahuy', name: 'Gia Huy', language: 'vi', gender: 'male', accent: 'Trung' },
  { id: 'lannhi', name: 'Lan Nhi', language: 'vi', gender: 'female', accent: 'Nam' },
  { id: 'linhsan', name: 'Linh San', language: 'vi', gender: 'female', accent: 'Nam' },
]

/** Tệp của hãng chỉ nằm ở máy của FPT.AI hoặc S3 của Amazon (ví dụ trong tài liệu); host khác là phản hồi lạ, không tải. */
export function fptFileHostOk(host: string): boolean {
  const h = host.toLowerCase()
  return h === 'fpt.ai' || h.endsWith('.fpt.ai') || /^([a-z0-9-]+\.)*s3([.-][a-z0-9-]+)*\.amazonaws\.com$/.test(h)
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

/**
 * FPT.AI chỉ đọc (không nhận giọng). Hãng trả URL tệp làm sau; aris chờ tệp sẵn sàng rồi tải về qua cùng bộ lọc mạng.
 * Hạn chờ `fptWaitMs` tính từ đầu `speak`, gồm cả lời gọi tạo tệp: mỗi lời gọi chỉ được dùng phần thời gian còn lại.
 */
export function fptAdapter(o: AdapterOptions): VoiceAdapter {
  const t = o.timeoutMs ?? 20_000
  const waitMs = o.fptWaitMs ?? 20_000
  const sleep = o.sleep ?? defaultSleep

  const request = async (text: string, voiceId: string, timeout: number): Promise<URL> => {
    if (!FPT_VOICES.some((v) => v.id === voiceId)) throw new VoiceError('BAD_INPUT')
    const res = await call(o.fetch, FPT_TTS_URL, {
      method: 'POST', headers: { 'api-key': o.apiKey, voice: voiceId, speed: '0', format: 'mp3', 'content-type': 'text/plain; charset=utf-8' },
      body: text,
    }, timeout)
    const j = await readJson<{ error?: number; async?: string }>(res)
    if (j.error !== 0 || typeof j.async !== 'string') throw new VoiceError('BAD_INPUT')
    let u: URL
    try { u = new URL(j.async) } catch { throw new VoiceError('UPSTREAM') }
    if (u.protocol !== 'https:' || u.username || u.password || u.port || !fptFileHostOk(u.hostname)) throw new VoiceError('BLOCKED')
    return u
  }

  return {
    kind: 'fpt',
    canListen: false,
    async listVoices() { return FPT_VOICES },
    async speak({ text, voiceId }) {
      const deadline = Date.now() + waitMs
      const left = () => deadline - Date.now()
      // Hãng nhận tối thiểu 3 ký tự.
      const u = await request(text.length < 3 ? `${text}...` : text, voiceId, Math.min(t, waitMs))
      const plain = `${u.origin}${u.pathname}`
      const search = u.search ? u.search.slice(1) : undefined
      for (;;) {
        if (left() <= 0) throw new VoiceError('TIMEOUT')
        try {
          const res = await call(o.fetch, plain, { headers: { accept: 'audio/mpeg' } }, Math.min(t, left()), search)
          return { audio: await readAudio(res), mime: 'audio/mpeg' }
        } catch (e) {
          // Tệp chưa có: S3 trả 403/404. Lỗi khác dừng ngay.
          const notYet = e instanceof VoiceError && (e.status === 403 || e.status === 404)
          if (!notYet) throw e
        }
        if (left() < 1000) throw new VoiceError('TIMEOUT')
        await sleep(1000)
      }
    },
    /** Hãng không có lời gọi kiểm rẻ: tạo thử "Xin chào" (tốn vài ký tự hạn mức), không tải tệp. */
    async check() { await request('Xin chào', 'banmai', t) },
  }
}
