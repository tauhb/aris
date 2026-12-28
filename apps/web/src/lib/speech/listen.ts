export type ListenError = 'denied' | 'nothing' | 'network' | 'other'
export interface ListenOptions {
  lang: string
  /** Toàn bộ chữ của lần nghe này; final=true là lần cuối, sau khi dừng. */
  onText: (text: string, final: boolean) => void
  onError: (e: ListenError) => void
  onEnd: () => void
  maxMs?: number
}
export interface ListenHandle { stop: () => void; abort: () => void }

interface Rec {
  lang: string; continuous: boolean; interimResults: boolean
  onresult: ((e: { results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null
  onerror: ((e: { error: string }) => void) | null
  onend: (() => void) | null
  start(): void; stop(): void; abort(): void
}
type RecCtor = new () => Rec
const ctor = (): RecCtor | null => {
  if (typeof window === 'undefined') return null
  const w = window as unknown as { SpeechRecognition?: RecCtor; webkitSpeechRecognition?: RecCtor }
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null
}
export const canListen = (): boolean => ctor() !== null
const join = (...xs: string[]) => xs.map((x) => x.trim()).filter(Boolean).join(' ')

export function startListening(o: ListenOptions): ListenHandle {
  const C = ctor()
  if (!C) { o.onError('other'); o.onEnd(); return { stop() {}, abort() {} } }
  const r = new C()
  r.lang = o.lang; r.continuous = true; r.interimResults = true
  let finals = ''; let interim = ''; let erred = false; let aborted = false; let ended = false
  r.onresult = (e) => {
    const all = Array.from(e.results)
    finals = join(...all.filter((x) => x.isFinal).map((x) => x[0].transcript))
    interim = join(...all.filter((x) => !x.isFinal).map((x) => x[0].transcript))
    o.onText(join(finals, interim), false)
  }
  r.onerror = (e) => {
    if (e.error === 'aborted') return
    erred = true
    o.onError(e.error === 'not-allowed' || e.error === 'service-not-allowed' ? 'denied' : e.error === 'no-speech' ? 'nothing' : e.error === 'network' ? 'network' : 'other')
  }
  r.onend = () => {
    if (ended) return
    ended = true; clearTimeout(timer)
    const text = join(finals, interim)
    if (!aborted) {
      if (text) o.onText(text, true)
      else if (!erred) o.onError('nothing')
    }
    o.onEnd()
  }
  const timer = setTimeout(() => r.stop(), o.maxMs ?? 60_000)
  try { r.start() } catch { clearTimeout(timer); ended = true; o.onError('other'); o.onEnd(); return { stop() {}, abort() {} } }
  return { stop: () => r.stop(), abort: () => { aborted = true; r.abort() } }
}
