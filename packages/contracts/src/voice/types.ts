export type VoiceKind = 'openai' | 'elevenlabs' | 'openai_compat' | 'fpt'
export const VOICE_KINDS: readonly VoiceKind[] = ['openai', 'elevenlabs', 'openai_compat', 'fpt']

/** `own`: giọng của chính tài khoản hãng (nhân bản, tự thiết kế), xếp lên đầu khi chọn. */
export interface VoiceInfo { id: string; name: string; language?: string; gender?: string; accent?: string; own?: boolean }

/** Lời gọi ra ngoài: `modelFetch` đã gắn chính sách mạng (chặn nội bộ, ghim IP, không theo redirect). `search` là query do aris đặt. */
export type VoiceFetch = (url: string, init: RequestInit, search?: string) => Promise<Response>

export type VoiceErrorCode = 'AUTH' | 'QUOTA' | 'TIMEOUT' | 'BAD_INPUT' | 'UPSTREAM' | 'BLOCKED'

const MESSAGES: Record<VoiceErrorCode, string> = {
  AUTH: 'Khoá giọng không hợp lệ hoặc hết quyền',
  QUOTA: 'Khoá giọng đã hết hạn mức',
  TIMEOUT: 'Hãng giọng không phản hồi kịp',
  BAD_INPUT: 'Hãng giọng từ chối yêu cầu',
  UPSTREAM: 'Hãng giọng đang lỗi',
  BLOCKED: 'Địa chỉ của hãng giọng không được phép',
}

/** Lỗi của hãng giọng. Câu lỗi cố định theo mã: không bao giờ chứa khoá, văn bản hay âm thanh. `status` chỉ để ghi log. */
export class VoiceError extends Error {
  constructor(readonly code: VoiceErrorCode, readonly status?: number) {
    super(MESSAGES[code])
    this.name = 'VoiceError'
  }
}

export interface SpeakInput { text: string; voiceId: string; lang?: string }
export interface SpeakOutput { audio: Buffer; mime: 'audio/mpeg' }
export interface TranscribeInput { audio: Buffer; mime: string; lang: string }

export interface VoiceAdapter {
  kind: VoiceKind
  canListen: boolean
  listVoices(): Promise<VoiceInfo[]>
  speak(o: SpeakInput): Promise<SpeakOutput>
  transcribe?(o: TranscribeInput): Promise<string>
  /** Kiểm khoá bằng lời gọi rẻ nhất của hãng; lỗi thì ném VoiceError. */
  check(): Promise<void>
}

export interface AdapterOptions {
  kind: VoiceKind
  apiKey: string
  /** Chỉ `openai_compat`: địa chỉ gốc server (không có /v1). */
  baseUrl?: string
  /** Chỉ `openai_compat`: tên giọng người dùng nhập khi server không trả danh sách. */
  voices?: string[]
  fetch: VoiceFetch
  /** Mặc định 20 giây cho mỗi lời gọi. */
  timeoutMs?: number
  /** FPT.AI: thời gian chờ tệp sẵn sàng tối đa. Mặc định 20 giây. */
  fptWaitMs?: number
  /** Chỉ test: thay `setTimeout` khi chờ tệp FPT. */
  sleep?: (ms: number) => Promise<void>
}

/** Mã ngôn ngữ hai chữ từ BCP-47 ('vi-VN' → 'vi'). */
export const langCode = (lang?: string) => (lang ?? 'vi-VN').split('-')[0]!.toLowerCase()

/** Thứ tự khi chọn giọng: giọng của tài khoản, rồi giọng tiếng Việt, rồi theo tên. */
export function sortVoices<T extends VoiceInfo>(vs: T[]): T[] {
  // Tên có dấu tiếng Việt (tách dấu bằng NFD) hay đ, hoặc hãng ghi ngôn ngữ/giọng Việt.
  const vi = (v: VoiceInfo) => (v.language ?? '').toLowerCase().startsWith('vi') || /vietnam/i.test(`${v.accent ?? ''} ${v.name}`) || /[\u0300-\u036f]|đ/i.test(v.name.normalize('NFD'))
  const rank = (v: VoiceInfo) => (v.own ? 0 : vi(v) ? 1 : 2)
  return [...vs].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, 'vi'))
}
