// biome-ignore-all lint/suspicious/noTemplateCurlyInString: chuỗi là mã nguồn mẫu cho bộ quét
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isVietnamese, scanText, scanPath, scanKeys } from './check.mjs'

test('bắt định danh tiếng Việt không dấu', () => {
  for (const t of ['link_tiep_tuc', 'GIAN_DOAN', 'xem_ket_qua', 'loiEdges', 'yeuCauKhach', 'tu-khach']) assert.equal(isVietnamese(t), true, t)
})
test('không bắt định danh tiếng Anh', () => {
  for (const t of ['resume_link', 'INTERRUPTED', 'read_result', 'errorEdges', 'customerRequest', 'guest-uploads', 'workflow_step_run']) assert.equal(isVietnamese(t), false, t)
})
test('bỏ qua comment, bắt trong chuỗi', () => {
  assert.deepEqual(scanText("// link_tiep_tuc\nconst a = 'tu_choi'", 'ts').map((h) => h.token), ['tu_choi'])
})
test('văn bản có dấu không bị bắt', () => {
  assert.deepEqual(scanText("const m = 'Lỗi khác, thử lại'", 'ts'), [])
})
test('tệp test: bỏ chuỗi dữ liệu mẫu, vẫn bắt tên biến', () => {
  assert.deepEqual(scanText("const banHang = { id: 'khong-co' }", 'ts', undefined, { dataStrings: true }).map((h) => h.token), ['banHang'])
})
test('không bắt token sau dấu gạch ngược', () => {
  assert.deepEqual(scanText("const p = 'a\\nTrang hiện có'", 'ts'), [])
})
test('tên tệp', () => {
  assert.deepEqual(scanPath('e2e/tests/hom-nay.spec.ts').map((h) => h.token), ['hom-nay'])
  assert.deepEqual(scanPath('e2e/tests/today.spec.ts'), [])
})
test('bắt key một âm tiết trong chuỗi', () => {
  for (const s of ['`truong_${n}`', "'muc'", "'-nhap'", '`${stem}-sua-${i}`', "'kb:nen'", '/^nhanh_\\d+$/', "'s_duyet001'", '`trang_${i}`']) assert.equal(scanKeys(s).length, 1, s)
})
test('không báo chữ hiển thị, chữ tiếng Anh, class CSS', () => {
  for (const s of ["'trang'", "'ghi'", "'hop'", "'gap-card'", "'tin'", "'Lỗi'", '`page_${n}`']) assert.deepEqual(scanKeys(s), [], s)
})
test('tệp test không bị luật key', () => {
  assert.deepEqual(scanText("const a = 'muc'", 'ts', undefined, { dataStrings: true }), [])
})
