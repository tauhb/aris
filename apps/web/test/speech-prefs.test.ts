import { expect, test } from 'vitest'
import { autoVoice, DEFAULT_PREFS, loadPrefs, pickVoice, savePrefs, sortVoices } from '../src/lib/speech/prefs.ts'

const V = (name: string, lang: string, localService = true) => ({ name, lang, voiceURI: `${name}|${lang}`, localService, default: false }) as SpeechSynthesisVoice

test('mặc định khi chưa lưu hoặc dữ liệu hỏng', () => {
  expect(loadPrefs()).toEqual(DEFAULT_PREFS)
  localStorage.setItem('aris.voice', '{hỏng')
  expect(loadPrefs()).toEqual(DEFAULT_PREFS)
  localStorage.setItem('aris.voice', JSON.stringify({ voiceURI: 3, rate: 9, sttLang: 'fr' }))
  expect(loadPrefs()).toEqual(DEFAULT_PREFS)
})
test('lưu rồi đọc lại', () => {
  savePrefs({ voiceURI: 'Linh|vi-VN', rate: 1.25, sttLang: 'en-US' })
  expect(loadPrefs()).toEqual({ voiceURI: 'Linh|vi-VN', rate: 1.25, sttLang: 'en-US' })
})
test('Tự chọn: Google tiếng Việt trước, rồi giọng hệ thống, rồi vi bất kỳ', () => {
  const linh = V('Linh', 'vi-VN'), g = V('Google Tiếng Việt', 'vi-VN', false), en = V('Samantha', 'en-US')
  expect(autoVoice([en, linh, g])).toBe(g)
  expect(autoVoice([en, linh])).toBe(linh)
  expect(autoVoice([en, V('Khác', 'vi_VN', false)])?.name).toBe('Khác')
  expect(autoVoice([en])).toBeNull()
})
test('giọng đã chọn còn thì dùng, mất thì về Tự chọn', () => {
  const linh = V('Linh', 'vi-VN'), en = V('Samantha', 'en-US')
  expect(pickVoice([linh, en], { ...DEFAULT_PREFS, voiceURI: en.voiceURI })).toBe(en)
  expect(pickVoice([linh, en], { ...DEFAULT_PREFS, voiceURI: 'mất' })).toBe(linh)
})
test('sắp giọng: tiếng Việt lên đầu, rồi theo ngôn ngữ và tên', () => {
  const r = sortVoices([V('B', 'en-US'), V('Linh', 'vi-VN'), V('A', 'de-DE')]).map((v) => v.name)
  expect(r).toEqual(['Linh', 'A', 'B'])
})
