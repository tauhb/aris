import { describe, expect, it } from 'vitest'
import { checkDraftVariants, chooseDraftMessage, draftText, SHARE_KEY_RE, type DraftsCard } from '../src/chat-tools.ts'

const v = (n: number, over: Record<string, unknown> = {}) => Array.from({ length: n }, (_, i) => ({ label: `Bản ${i + 1}`, body: `Nội dung ${i + 1}`, ...over }))

describe('checkDraftVariants', () => {
  it('nhận 2 và 5 bản', () => {
    expect(checkDraftVariants({ type: 'post', variants: v(2) }).ok).toBe(true)
    expect(checkDraftVariants({ type: 'post', variants: v(5) }).ok).toBe(true)
  })
  it('từ chối 1 và 6 bản', () => {
    expect(checkDraftVariants({ type: 'post', variants: v(1) }).ok).toBe(false)
    expect(checkDraftVariants({ type: 'post', variants: v(6) }).ok).toBe(false)
  })
  it('post cấm subject và to; email cấm platform', () => {
    expect(checkDraftVariants({ type: 'post', variants: v(2, { subject: 'x' }) }).ok).toBe(false)
    expect(checkDraftVariants({ type: 'post', to: 'a@b.vn', variants: v(2) }).ok).toBe(false)
    expect(checkDraftVariants({ type: 'email', platform: 'x', variants: v(2) }).ok).toBe(false)
    expect(checkDraftVariants({ type: 'email', to: 'a@b.vn', variants: v(2, { subject: 'Chào' }) }).ok).toBe(true)
  })
  it('từ chối body 8001 ký tự, nhận 8000', () => {
    expect(checkDraftVariants({ type: 'post', variants: v(2, { body: 'a'.repeat(8001) }) }).ok).toBe(false)
    expect(checkDraftVariants({ type: 'post', variants: v(2, { body: 'a'.repeat(8000) }) }).ok).toBe(true)
  })
  it('lỗi là chuỗi tiếng Anh ngắn', () => {
    const r = checkDraftVariants({ type: 'post', variants: v(1) })
    expect(r.ok === false && r.error.length > 0 && r.error.length < 200).toBe(true)
  })
})

const card = (over: Partial<DraftsCard> = {}): DraftsCard => ({
  kind: 'drafts', id: 'd1', type: 'email', variants: [{ label: 'Trang trọng', subject: 'Chào A', body: 'Kính gửi A' }, { label: 'Thân mật', subject: 'Hi A', body: 'Chào A nhé' }],
  chosen: null, edited: {}, ...over,
})

describe('draftText và chooseDraftMessage', () => {
  it('lấy bản gốc, bản sửa thì ưu tiên', () => {
    expect(draftText(card(), 1)).toEqual({ subject: 'Hi A', body: 'Chào A nhé' })
    expect(draftText(card({ edited: { 1: { subject: 'Hi B', body: 'Sửa' } } }), 1)).toEqual({ subject: 'Hi B', body: 'Sửa' })
  })
  it('câu chọn có số thứ tự, nhãn, tiêu đề và thân', () => {
    expect(chooseDraftMessage(card(), 1)).toBe('Dùng bản 2 (Thân mật):\n\nTiêu đề: Hi A\n\nChào A nhé')
  })
  it('post không có tiêu đề', () => {
    const c = card({ type: 'post', variants: [{ label: 'A', body: 'x' }, { label: 'B', body: 'y' }] })
    expect(chooseDraftMessage(c, 0)).toBe('Dùng bản 1 (A):\n\nx')
  })
})

describe('SHARE_KEY_RE', () => {
  it('16–64 ký tự an toàn URL', () => {
    expect(SHARE_KEY_RE.test('a'.repeat(16))).toBe(true)
    expect(SHARE_KEY_RE.test('a'.repeat(15))).toBe(false)
    expect(SHARE_KEY_RE.test('a/b'.padEnd(20, 'c'))).toBe(false)
  })
})
