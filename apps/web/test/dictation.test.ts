import { expect, test } from 'vitest'
import { applyDictation, beginDictation } from '../src/lib/speech/dictation.ts'

test('chèn vào ô trống', () => {
  expect(applyDictation(beginDictation('', 0), 'xin chào')).toEqual({ text: 'xin chào', caret: 8 })
})
test('chèn giữa câu, tự thêm khoảng trắng hai bên khi thiếu', () => {
  const b = beginDictation('Gửi anh.', 3)
  expect(applyDictation(b, 'báo cáo')).toEqual({ text: 'Gửi báo cáo anh.', caret: 11 })
})
test('không thêm khoảng trắng thừa', () => {
  const b = beginDictation('Gửi  anh', 4)
  expect(applyDictation(b, 'cho').text).toBe('Gửi cho anh')
})
test('chữ rỗng thì trả lại nguyên bản', () => {
  expect(applyDictation(beginDictation('abc', 1), '  ')).toEqual({ text: 'abc', caret: 1 })
})
