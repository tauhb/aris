import { expect, test } from 'vitest'
import { isRepeat, normalize, similarity } from '../src/bots/chain-guard.ts'

test('normalize bỏ dấu câu, chữ hoa, khoảng trắng; giữ dấu tiếng Việt', () => {
  expect(normalize('  Cảm ơn   BẠN nhiều nhé!! ')).toBe('cảm ơn bạn nhiều nhé')
  expect(normalize('Đã xong.')).not.toBe(normalize('Da xong'))
})

test('similarity: giống hệt là 1, khác hẳn gần 0', () => {
  expect(similarity('Cảm ơn bạn nhiều nhé!', 'cảm ơn  bạn nhiều nhé')).toBe(1)
  expect(similarity('Làm báo cáo tuần giúp', 'Soạn thư mời khách hàng')).toBeLessThan(0.2)
})

test('tin dưới 3 từ so khớp tuyệt đối sau chuẩn hoá', () => {
  expect(similarity('Ok!', 'ok')).toBe(1)
  expect(similarity('Ok', 'Xong')).toBe(0)
  expect(similarity('Ok', 'Ok xong rồi nhé')).toBe(0)
})

test('hai tin cùng khung câu chỉ khác một chữ cái tên không bị coi là lặp', () => {
  expect(isRepeat('việc B chuyển tiếp', ['việc A chuyển tiếp'])).toBe(false)
})

test('isRepeat: lặp gần nguyên văn (≥ 90%) bị bắt, cả khi chỉ thêm dấu câu', () => {
  const prev = ['Báo cáo tuần này có số liệu nào bất thường không?']
  expect(isRepeat('Báo cáo tuần này có số liệu nào bất thường không', prev)).toBe(true)
  expect(isRepeat('Hãy soạn bản tóm tắt cuộc họp sáng nay', prev)).toBe(false)
  expect(isRepeat('bất kỳ', [])).toBe(false)
})
