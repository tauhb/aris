import { afterEach, expect, test, vi } from 'vitest'
import { canSpeak, hasSpeakableText, onSpeakingChange, speak, speakingId, stopSpeaking } from '../src/lib/speech/speak.ts'
import { installFakeSynth, uninstallSpeech } from './speech-fakes.ts'

afterEach(() => { stopSpeaking(); uninstallSpeech(); vi.useRealTimers() })

test('không có speechSynthesis thì canSpeak false và speak không làm gì', () => {
  expect(canSpeak()).toBe(false)
  speak('m1', 'xin chào')
  expect(speakingId()).toBeNull()
})
test('đọc theo đoạn, đúng giọng và tốc độ; xong thì hết trạng thái đọc', () => {
  const linh = { name: 'Linh', lang: 'vi-VN', voiceURI: 'Linh', localService: true }
  const f = installFakeSynth([linh])
  const seen: (string | null)[] = []
  const off = onSpeakingChange(() => seen.push(speakingId()))
  speak('m1', `${'Một câu khá dài. '.repeat(20)}`, { voiceURI: null, rate: 1.25, sttLang: 'vi-VN' })
  expect(speakingId()).toBe('m1')
  expect(f.spoken.length).toBeGreaterThan(1)
  expect(f.spoken.every((u) => u.text.length <= 200 && u.rate === 1.25 && u.lang === 'vi-VN')).toBe(true)
  expect(f.spoken[0].voice).toBe(linh)
  f.finishAll()
  expect(speakingId()).toBeNull()
  expect(seen).toEqual(['m1', null])
  off()
})
test('đọc tin khác thì tin trước dừng; dừng tay thì hết trạng thái', () => {
  vi.useFakeTimers()
  const f = installFakeSynth()
  speak('m1', 'Tin một.')
  speak('m2', 'Tin hai.')
  expect(speakingId()).toBe('m2')
  expect(f.synth.cancel).toHaveBeenCalled()
  // Đang đọc thì chờ một nhịp sau cancel rồi mới đọc tin mới (Chrome bỏ qua speak ngay sau cancel).
  expect(f.spoken).toHaveLength(0)
  vi.advanceTimersByTime(50)
  expect(f.spoken.map((u) => u.text)).toEqual(['Tin hai.'])
  expect(f.synth.resume).toHaveBeenCalled()
  stopSpeaking()
  expect(speakingId()).toBeNull()
})
test('không có giọng tiếng Việt thì vẫn đọc với lang vi-VN', () => {
  const f = installFakeSynth([{ name: 'Samantha', lang: 'en-US', voiceURI: 'S', localService: true }])
  speak('m1', 'Xin chào.')
  expect(f.spoken[0].voice).toBeNull()
  expect(f.spoken[0].lang).toBe('vi-VN')
})
test('hasSpeakableText: chữ có, rỗng không', () => {
  expect(hasSpeakableText('**A**')).toBe(true)
  expect(hasSpeakableText('  ')).toBe(false)
})
