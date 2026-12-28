import { CARE } from '@aris/contracts/channels'

export class VoiceTooLong extends Error { constructor() { super('tin thoại quá dài'); this.name = 'VoiceTooLong' } }
export interface Transcriber { transcribe(audio: Buffer, mime: string): Promise<{ text: string; seconds: number }> }

/** Gọi whisper.cpp server (container aris-whisper, chỉ trong mạng nội bộ): POST /inference, multipart. Server tự đổi định dạng bằng ffmpeg (cờ --convert). */
export function httpTranscriber(url: string, f: typeof fetch = fetch): Transcriber {
  const base = url.replace(/\/+$/, '')
  return {
    async transcribe(audio, mime) {
      const form = new FormData()
      form.set('file', new Blob([new Uint8Array(audio)], { type: mime }), 'tin-thoai.bin')
      form.set('response_format', 'verbose_json')
      form.set('language', 'vi')
      form.set('temperature', '0')
      const r = await f(`${base}/inference`, { method: 'POST', body: form, signal: AbortSignal.timeout(180_000) })
      if (!r.ok) throw new Error(`whisper trả ${r.status}`)
      const j = (await r.json()) as { text?: string; duration?: number; segments?: Array<{ end?: number }> }
      const seconds = Math.round(j.duration ?? j.segments?.at(-1)?.end ?? 0)
      if (seconds > CARE.voiceMaxSeconds) throw new VoiceTooLong()
      return { text: (j.text ?? '').trim(), seconds }
    },
  }
}
