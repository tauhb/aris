import { act, render, screen } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test } from 'vitest'
import { loadPrefs } from '../src/lib/speech/prefs.ts'
import { stopSpeaking } from '../src/lib/speech/speak.ts'
import { VoiceSettings } from '../src/settings/VoiceSettings.tsx'
import { installFakeRecognition, installFakeSynth, uninstallSpeech } from './speech-fakes.ts'

afterEach(() => { stopSpeaking(); uninstallSpeech() })
const linh = { name: 'Linh', lang: 'vi-VN', voiceURI: 'Linh', localService: true }
const sam = { name: 'Samantha', lang: 'en-US', voiceURI: 'Samantha', localService: true }

test('không có cả hai API thì không hiện khối', () => {
  const { container } = render(<VoiceSettings />)
  expect(container.textContent).toBe('')
})
test('đủ API: giọng Tự chọn kèm tên giọng tự chọn, giọng Việt lên đầu', () => {
  installFakeSynth([sam, linh]); installFakeRecognition()
  render(<VoiceSettings />)
  expect(screen.getByText('Giọng trình duyệt')).toBeTruthy()
  const sel = screen.getByLabelText('Giọng') as HTMLSelectElement
  expect(Array.from(sel.options).map((o) => o.textContent)).toEqual(['Tự chọn · Linh', 'Linh · vi-VN', 'Samantha · en-US'])
  expect(screen.getByText(/Lưu trên máy này\./)).toBeTruthy()
  expect(screen.getByText(/Khi nói, trình duyệt gửi âm thanh tới dịch vụ nhận giọng của nó\./)).toBeTruthy()
})
test('đổi giọng, tốc độ, ngôn ngữ thì lưu ngay', async () => {
  installFakeSynth([sam, linh]); installFakeRecognition()
  render(<VoiceSettings />)
  await userEvent.selectOptions(screen.getByLabelText('Giọng'), 'Samantha')
  await userEvent.selectOptions(screen.getByLabelText('Tốc độ'), '1.25')
  await userEvent.selectOptions(screen.getByLabelText('Ngôn ngữ khi nói'), 'en-US')
  expect(loadPrefs()).toEqual({ voiceURI: 'Samantha', rate: 1.25, sttLang: 'en-US' })
  await userEvent.selectOptions(screen.getByLabelText('Giọng'), '')
  expect(loadPrefs().voiceURI).toBeNull()
})
test('Nghe thử đọc câu mẫu bằng giọng đang chọn', async () => {
  const f = installFakeSynth([linh])
  render(<VoiceSettings />)
  await userEvent.click(screen.getByRole('button', { name: 'Nghe thử' }))
  expect(f.spoken).toHaveLength(1)
  expect(f.spoken[0].voice).toBe(linh)
})
test('chỉ có mic: chỉ còn Ngôn ngữ khi nói, không có Nghe thử', () => {
  installFakeRecognition()
  render(<VoiceSettings />)
  expect(screen.queryByLabelText('Giọng')).toBeNull()
  expect(screen.getByLabelText('Ngôn ngữ khi nói')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Nghe thử' })).toBeNull()
})
test('danh sách giọng nạp lại khi trình duyệt báo voiceschanged', () => {
  const f = installFakeSynth([])
  render(<VoiceSettings />)
  ;(f.synth as unknown as { getVoices: () => unknown[] }).getVoices = () => [linh]
  act(() => { f.synth.dispatchEvent(new Event('voiceschanged')) })
  expect((screen.getByLabelText('Giọng') as HTMLSelectElement).options[0].textContent).toBe('Tự chọn · Linh')
})
