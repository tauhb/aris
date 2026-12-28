import { expect, test } from 'vitest'
import { voiceSub } from '../src/lib/speech/voiceLabel.ts'

test('nhãn phụ của giọng: vùng và giới tính tiếng Việt, bỏ "standard", giọng của bạn đứng đầu', () => {
  expect(voiceSub({ accent: 'northern', gender: 'male' })).toBe('miền Bắc · Nam')
  expect(voiceSub({ accent: 'vi-standard', own: true })).toBe('Giọng của bạn')
  expect(voiceSub({ accent: 'standard', gender: 'female' })).toBe('Nữ')
  expect(voiceSub({ accent: 'Bắc', gender: 'female' })).toBe('miền Bắc · Nữ')
  expect(voiceSub({ accent: 'american', gender: 'neutral' }, ['ElevenLabs'])).toBe('ElevenLabs · Mỹ · Trung tính')
  expect(voiceSub({ accent: 'scottish' })).toBe('scottish')
})
