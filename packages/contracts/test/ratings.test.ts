import { expect, test } from 'vitest'
import { cleanComment, larkRating, ratingOfEmoji, slackRating } from '../src/ratings.ts'

test('ratingOfEmoji chuẩn hoá biến thể và tông da', () => {
  expect(ratingOfEmoji('👍🏽')).toBe(1); expect(ratingOfEmoji('❤')).toBe(1); expect(ratingOfEmoji('❤️')).toBe(1)
  expect(ratingOfEmoji('👎')).toBe(-1); expect(ratingOfEmoji('😂')).toBeNull()
})
test('slackRating bỏ skin-tone; larkRating đúng mã', () => {
  expect(slackRating('+1::skin-tone-3')).toBe(1); expect(slackRating('rage')).toBe(-1); expect(slackRating('eyes')).toBeNull()
  expect(larkRating('THUMBSUP')).toBe(1); expect(larkRating('Fire')).toBe(1); expect(larkRating('FIRE')).toBeNull(); expect(larkRating('OK')).toBeNull()
})
test('cleanComment bỏ ký tự điều khiển, cắt 2000, rỗng thành null', () => {
  expect(cleanComment(' a\u0007b\n ')).toBe('ab'); expect(cleanComment('   ')).toBeNull(); expect(cleanComment('x'.repeat(2100))!.length).toBe(2000)
})
