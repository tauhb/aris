import { ModelEgressDenied } from '../model-egress.ts'
import { VoiceError, type VoiceFetch } from './types.ts'

export const AUDIO_MAX_BYTES = 25 * 1024 * 1024

export function codeOfStatus(status: number): VoiceError {
  if (status === 401 || status === 403) return new VoiceError('AUTH', status)
  if (status === 402 || status === 429) return new VoiceError('QUOTA', status)
  if (status >= 500) return new VoiceError('UPSTREAM', status)
  return new VoiceError('BAD_INPUT', status)
}

const isTimeout = (e: unknown) => {
  const n = (e as { name?: string } | null)?.name
  return n === 'TimeoutError' || n === 'AbortError'
}

/** Gọi hãng có hạn giờ; mọi lỗi mạng thành VoiceError (không để lọt thông điệp gốc có thể chứa URL hay thân). */
export async function call(f: VoiceFetch, url: string, init: RequestInit, timeoutMs: number, search?: string): Promise<Response> {
  let res: Response
  try {
    res = await f(url, { ...init, signal: AbortSignal.timeout(timeoutMs) }, search)
  } catch (e) {
    if (e instanceof VoiceError) throw e
    if (e instanceof ModelEgressDenied) throw new VoiceError('BLOCKED')
    if (isTimeout(e)) throw new VoiceError('TIMEOUT')
    throw new VoiceError('UPSTREAM')
  }
  if (!res.ok) { await res.body?.cancel().catch(() => {}); throw codeOfStatus(res.status) }
  return res
}

/** Thân là âm thanh: trang lỗi (HTML, XML, JSON, chữ) dù 200 vẫn là lỗi hãng, không lưu như mp3. */
export async function readAudio(res: Response, max = AUDIO_MAX_BYTES): Promise<Buffer> {
  const ct = (res.headers.get('content-type') ?? '').toLowerCase()
  if (ct.startsWith('text/') || ct.includes('json') || ct.includes('xml')) { await res.body?.cancel().catch(() => {}); throw new VoiceError('UPSTREAM') }
  const b = await readBytes(res, max)
  if (!b.length) throw new VoiceError('UPSTREAM')
  return b
}

/** Đọc thân có giới hạn; quá giờ hay quá cỡ thành VoiceError. */
export async function readBytes(res: Response, max = AUDIO_MAX_BYTES): Promise<Buffer> {
  const chunks: Buffer[] = []
  let size = 0
  try {
    for await (const c of res.body ?? []) {
      size += (c as Uint8Array).length
      if (size > max) { await res.body?.cancel().catch(() => {}); throw new VoiceError('UPSTREAM') }
      chunks.push(Buffer.from(c as Uint8Array))
    }
  } catch (e) {
    if (e instanceof VoiceError) throw e
    throw new VoiceError(isTimeout(e) ? 'TIMEOUT' : 'UPSTREAM')
  }
  return Buffer.concat(chunks)
}

export async function readJson<T>(res: Response, max = 4 * 1024 * 1024): Promise<T> {
  const b = await readBytes(res, max)
  try { return JSON.parse(b.toString('utf8')) as T } catch { throw new VoiceError('UPSTREAM') }
}

/** Phần mở rộng tệp theo mime, cho multipart. */
export function extOf(mime: string): string {
  const m = mime.split(';')[0]!.trim().toLowerCase()
  if (m.includes('webm')) return 'webm'
  if (m.includes('mp4') || m.includes('m4a') || m.includes('aac')) return 'mp4'
  if (m.includes('ogg')) return 'ogg'
  if (m.includes('wav')) return 'wav'
  if (m.includes('mpeg') || m.includes('mp3')) return 'mp3'
  return 'webm'
}
