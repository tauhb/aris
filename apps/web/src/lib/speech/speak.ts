import { loadPrefs, pickVoice, type VoicePrefs } from './prefs.ts'
import { chunkText, speakableText } from './text.ts'

let current: string | null = null
let gen = 0
const listeners = new Set<() => void>()
const emit = () => { for (const l of listeners) l() }
let hooked = false
function hook() { if (!hooked) { hooked = true; window.addEventListener('pagehide', stopSpeaking) } }

export function canSpeak(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined'
}
export const speakingId = (): string | null => current
export function onSpeakingChange(l: () => void): () => void { listeners.add(l); return () => { listeners.delete(l) } }
export const hasSpeakableText = (md: string): boolean => speakableText(md).length > 0

/**
 * Một phần tử Audio dùng chung cho mọi đoạn: mở khoá bằng play() ngay trong cú bấm, sau đó chỉ đổi src.
 * Safari/iOS từ chối play() ngoài cử chỉ người dùng nếu mỗi đoạn là một phần tử mới.
 */
let player: HTMLAudioElement | null = null
let audio: HTMLAudioElement | null = null
const urls: string[] = []
/** WAV rỗng để mở khoá phát trong cú bấm. */
const SILENT = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA='
function stopAudio(): void {
  if (audio) { audio.onended = null; audio.onerror = null; audio.pause(); audio = null }
  for (const u of urls.splice(0)) URL.revokeObjectURL(u)
}

/** Tin đang đọc bằng giọng trình duyệt vì giọng của bot lỗi: nút hiện một dòng báo. */
let fellBack: string | null = null
export const fallbackId = (): string | null => fellBack

export function stopSpeaking(): void {
  gen++
  if (canSpeak()) window.speechSynthesis.cancel()
  stopAudio()
  fellBack = null
  if (current !== null) { current = null; emit() }
}

/** Đọc một tin; cả app chỉ đọc một tin một lúc. `id` là id tin (hoặc "voice-preview"). */
export function speak(id: string, md: string, prefs: VoicePrefs = loadPrefs()): void {
  if (!canSpeak()) return
  hook()
  const synth = window.speechSynthesis
  const busy = synth.speaking || synth.pending
  stopSpeaking()
  const parts = chunkText(speakableText(md))
  if (!parts.length) return
  const my = ++gen
  current = id; emit()
  // Chrome có lúc bỏ qua speak() gọi ngay sau cancel(): đang đọc thì chờ một nhịp.
  const run = () => {
  if (gen !== my) return
  synth.resume()
  const voice = pickVoice(synth.getVoices(), prefs)
  parts.forEach((p, i) => {
    const u = new SpeechSynthesisUtterance(p)
    if (voice) u.voice = voice
    u.lang = voice?.lang ?? 'vi-VN'
    u.rate = prefs.rate
    if (i === parts.length - 1) {
      const done = () => { if (gen === my) { current = null; emit() } }
      u.onend = done; u.onerror = done
    }
    synth.speak(u)
  })
  }
  if (busy) setTimeout(run, 50); else run()
}

/** Đoạn đọc to của server (GĐ 6B): cùng cách chia với /api/voice/read để đọc tiếp bằng trình duyệt từ đúng đoạn lỗi. */
export const SERVER_PART_CHARS = 1000
type Fetch = (url: string) => Promise<Response>

/**
 * Đọc một tin bot bằng giọng của bot qua server: phát lần lượt từng đoạn mp3, xin đoạn kế khi đoạn trước bắt đầu phát.
 * 409 (người dùng chọn giọng trình duyệt hay bot không có giọng): đọc bằng trình duyệt như 6A.
 * Lỗi khác: đọc phần còn lại bằng trình duyệt và báo một dòng.
 */
export function speakViaServer(id: string, md: string, f: Fetch = (u) => fetch(u, { credentials: 'same-origin' })): void {
  hook()
  stopSpeaking()
  const parts = chunkText(speakableText(md), SERVER_PART_CHARS)
  if (!parts.length) return
  const my = ++gen
  current = id; emit()
  // Còn trong cú bấm: mở khoá phần tử phát (lỗi thì bỏ qua, trình duyệt khác không cần).
  if (!player) player = new Audio()
  const el = player
  el.onended = null; el.onerror = null
  el.src = SILENT
  el.play()?.catch?.(() => {})
  const load = (i: number): Promise<{ url: string; total: number } | { status: number }> =>
    f(`/api/voice/read?messageId=${encodeURIComponent(id)}&part=${i}`).then(async (r) => {
      if (!r.ok) return { status: r.status }
      const blob = await r.blob()
      // Đã dừng hay đổi tin trong lúc tải: không tạo URL (khỏi rò).
      if (gen !== my) return { status: -1 }
      const url = URL.createObjectURL(blob)
      urls.push(url)
      return { url, total: Number(r.headers.get('x-parts')) || parts.length }
    }).catch(() => ({ status: 0 }))
  const browserFrom = (i: number, note: boolean) => {
    if (gen !== my) return
    stopAudio()
    if (!canSpeak()) { current = null; emit(); return }
    speak(id, parts.slice(i).join(' '))
    if (note) { fellBack = id; emit() }
  }
  const play = (i: number, got: Promise<{ url: string; total: number } | { status: number }>) => {
    void got.then((r) => {
      if (gen !== my) return
      if ('status' in r) { browserFrom(i, !(i === 0 && r.status === 409)); return }
      const a = el
      audio = a
      a.src = r.url
      const next = i + 1 < r.total ? load(i + 1) : null
      a.onended = () => {
        if (gen !== my) return
        // Đoạn đã phát xong: thu hồi URL ngay.
        URL.revokeObjectURL(r.url); const k = urls.indexOf(r.url); if (k >= 0) urls.splice(k, 1)
        if (next) play(i + 1, next); else { stopAudio(); current = null; emit() }
      }
      a.onerror = () => browserFrom(i, true)
      a.play().catch(() => browserFrom(i, true))
    })
  }
  play(0, load(0))
}
