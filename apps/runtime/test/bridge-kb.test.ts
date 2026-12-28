import { expect, test } from 'vitest'
// @ts-expect-error bridge là JS thuần
import { GUEST_ALLOWED, guestPersonaText, KB_TOOLS, kbLine, personaText } from '../bridge/index.js'

test('kbLine: rỗng khi không có bộ; có bộ thì nhắc gọi kb_search; docs-only thêm luật không đoán', () => {
  expect(kbLine([], false)).toBe('')
  expect(kbLine(undefined, true)).toBe('')
  expect(kbLine(['Sổ tay'], false)).toContain('Kho kiến thức: Sổ tay.')
  expect(kbLine(['Sổ tay'], false)).not.toContain('không đoán')
  expect(kbLine(['Sổ tay'], true)).toContain('không đoán')
})

test('KB_TOOLS khai kb_search gọi kb.search, query bắt buộc', () => {
  expect(KB_TOOLS.map((t: { name: string; call: string }) => [t.name, t.call])).toEqual([['kb_search', 'kb.search']])
  expect(KB_TOOLS[0].parameters.required).toEqual(['query'])
})

test('kb_search khai sources (mảng chuỗi) và updated_after (chuỗi), không bắt buộc', () => {
  const props = KB_TOOLS[0].parameters.properties
  expect(props.sources).toMatchObject({ type: 'array', items: { type: 'string' } })
  expect(props.updated_after.type).toBe('string')
})

test('persona có dòng Kho ngay sau dòng kết nối, trước hướng dẫn riêng; không có bộ thì không có dòng', () => {
  const p = personaText({ name: 'Lan', instructions: 'x', connectors: [{ label: 'Gmail', account: 'a@x.vn' }], kb: ['Sổ tay', 'Sản phẩm'], kbDocsOnly: true })
  expect(p.indexOf('Kết nối có thể dùng')).toBeLessThan(p.indexOf('Kho kiến thức: Sổ tay, Sản phẩm.'))
  expect(p.indexOf('Kho kiến thức')).toBeLessThan(p.indexOf('Hướng dẫn riêng cho Lan'))
  expect(p).toContain('không đoán')
  expect(personaText({ name: 'Lan', instructions: 'x' })).not.toContain('Kho kiến thức')
})

test('phiên khách: kb_search trong danh sách trắng; persona khách có dòng Kho khi có bộ', () => {
  expect(GUEST_ALLOWED.has('kb_search')).toBe(true)
  expect(guestPersonaText({ name: 'Tín', instructions: '', kb: ['Sản phẩm'], docsOnly: true })).toContain('Kho kiến thức: Sản phẩm.')
  expect(guestPersonaText({ name: 'Tín', instructions: '' })).not.toContain('Kho kiến thức')
})
