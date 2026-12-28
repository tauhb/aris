import { safeGet, safeSet } from '../storage.ts'

export type SttLang = 'vi-VN' | 'en-US'
export interface VoicePrefs { voiceURI: string | null; rate: number; sttLang: SttLang }
export const RATES: readonly number[] = [0.75, 1, 1.25, 1.5]
export const DEFAULT_PREFS: VoicePrefs = { voiceURI: null, rate: 1, sttLang: 'vi-VN' }
const KEY = 'aris.voice'

/** Cài đặt giọng lưu trên máy này; sai kiểu thì về mặc định. */
export function loadPrefs(): VoicePrefs {
  try {
    const v = JSON.parse(safeGet(KEY) ?? 'null') as Partial<VoicePrefs> | null
    if (!v || typeof v !== 'object') return { ...DEFAULT_PREFS }
    const okVoice = v.voiceURI === null || typeof v.voiceURI === 'string'
    const okRate = typeof v.rate === 'number' && RATES.includes(v.rate)
    const okLang = v.sttLang === 'vi-VN' || v.sttLang === 'en-US'
    if (!okVoice || !okRate || !okLang) return { ...DEFAULT_PREFS }
    return { voiceURI: v.voiceURI ?? null, rate: v.rate as number, sttLang: v.sttLang as SttLang }
  } catch { return { ...DEFAULT_PREFS } }
}
export function savePrefs(p: VoicePrefs): void { safeSet(KEY, JSON.stringify(p)) }

const isVi = (v: SpeechSynthesisVoice) => v.lang.toLowerCase().replace('_', '-').startsWith('vi')

export function sortVoices(vs: readonly SpeechSynthesisVoice[]): SpeechSynthesisVoice[] {
  return [...vs].sort((a, b) => Number(isVi(b)) - Number(isVi(a)) || a.lang.localeCompare(b.lang) || a.name.localeCompare(b.name))
}
/** "Tự chọn": giọng Google tiếng Việt, rồi giọng hệ thống (vd. Linh), rồi giọng vi bất kỳ. */
export function autoVoice(vs: readonly SpeechSynthesisVoice[]): SpeechSynthesisVoice | null {
  const vi = vs.filter(isVi)
  return vi.find((v) => /google/i.test(v.name)) ?? vi.find((v) => v.localService) ?? vi[0] ?? null
}
export function pickVoice(vs: readonly SpeechSynthesisVoice[], p: VoicePrefs): SpeechSynthesisVoice | null {
  return (p.voiceURI ? vs.find((v) => v.voiceURI === p.voiceURI) : undefined) ?? autoVoice(vs)
}
