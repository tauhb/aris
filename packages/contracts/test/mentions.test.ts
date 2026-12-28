import { expect, test } from 'vitest'
import { parseMentions } from '../src/mentions.ts'

const names = ['Mai', 'Mai Anh', 'Trưởng nhóm', 'An']
const of = (t: string) => parseMentions(t, names)

test('khớp tên dài nhất, có dấu cách, không phân biệt hoa thường', () => {
  expect(of('@Mai Anh làm đi').names).toEqual(['Mai Anh'])
  expect(of('@mai làm đi').names).toEqual(['Mai'])
  expect(of('@TRƯỞNG NHÓM ơi').names).toEqual(['Trưởng nhóm'])
})
test('nhiều tên không trùng, theo thứ tự xuất hiện', () => {
  expect(of('@An và @Mai, @An').names).toEqual(['An', 'Mai'])
})
test('@everyone, kể cả viết hoa', () => {
  expect(of('@everyone họp').everyone).toBe(true)
  expect(of('@EVERYONE').everyone).toBe(true)
  expect(of('@everyones').everyone).toBe(false)
})
test('phải đứng đầu từ và kết thúc đúng tên', () => {
  expect(of('a@An').names).toEqual([])
  expect(of('@Anh').names).toEqual([])
  expect(of('@An, xong').names).toEqual(['An'])
})
test('bỏ code, link, email, trích dẫn', () => {
  expect(of('`@An`').names).toEqual([])
  expect(of('```\n@An\n```').names).toEqual([])
  expect(of('https://x.vn/@An').names).toEqual([])
  expect(of('an@An.vn').names).toEqual([])
  expect(of('> @An nói\nthật').names).toEqual([])
  expect(of('> @An nói\n@Mai xem').names).toEqual(['Mai'])
})
