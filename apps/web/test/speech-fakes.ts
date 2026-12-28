import { vi } from 'vitest'

export class FakeUtterance {
  text: string; voice: unknown = null; lang = ''; rate = 1
  onend: (() => void) | null = null; onerror: (() => void) | null = null
  constructor(t: string) { this.text = t }
}
/** speechSynthesis giả: speak() xếp hàng, cancel() bỏ hàng và gọi onerror; finishAll() đọc xong cả hàng. */
export function installFakeSynth(voices: Partial<SpeechSynthesisVoice>[] = []) {
  const spoken: FakeUtterance[] = []
  const synth = Object.assign(new EventTarget(), {
    speak: vi.fn((u: FakeUtterance) => { spoken.push(u) }),
    cancel: vi.fn(() => { for (const u of spoken.splice(0)) u.onerror?.() }),
    getVoices: () => voices as SpeechSynthesisVoice[],
    resume: vi.fn(),
    pending: false,
  })
  // Object.assign chép giá trị getter một lần, nên định nghĩa riêng để speaking đổi theo hàng đợi.
  Object.defineProperty(synth, 'speaking', { get: () => spoken.length > 0 })
  vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance)
  Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: synth })
  return { spoken, synth, finishAll: () => { const q = spoken.splice(0); for (const u of q) u.onend?.() } }
}

type Result = { isFinal: boolean; 0: { transcript: string }; length: 1 }
export class FakeRecognition {
  static made: FakeRecognition[] = []
  lang = ''; continuous = false; interimResults = false; started = false
  onresult: ((e: { resultIndex: number; results: ArrayLike<Result> }) => void) | null = null
  onerror: ((e: { error: string }) => void) | null = null
  onend: (() => void) | null = null
  private results: Result[] = []
  constructor() { FakeRecognition.made.push(this) }
  start() { this.started = true }
  stop() { this.onend?.() }
  abort() { this.onerror?.({ error: 'aborted' }); this.onend?.() }
  /** Thay toàn bộ danh sách kết quả của phiên, như Chrome ở chế độ continuous. */
  say(parts: Array<[string, boolean]>) {
    this.results = parts.map(([t, f]) => Object.assign([{ transcript: t }], { isFinal: f }) as unknown as Result)
    this.onresult?.({ resultIndex: 0, results: this.results })
  }
  fail(error: string) { this.onerror?.({ error }) }
}
export function installFakeRecognition() {
  FakeRecognition.made = []
  Object.defineProperty(window, 'webkitSpeechRecognition', { configurable: true, value: FakeRecognition })
  return { last: () => FakeRecognition.made.at(-1) as FakeRecognition, made: FakeRecognition.made }
}
export function uninstallSpeech() {
  vi.unstubAllGlobals()
  for (const k of ['speechSynthesis', 'SpeechRecognition', 'webkitSpeechRecognition']) {
    try { delete (window as unknown as Record<string, unknown>)[k] } catch {}
  }
}
