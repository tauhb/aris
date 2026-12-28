import { reviewBy, type MemoryItem } from '@aris/db'
import { expect, test } from 'vitest'
import { checkOps, FORGOTTEN_WHY, parseOps, secretHit, VI_SECRET } from '../src/memory-review/ops.ts'
import { REVIEW_SYSTEM, reviewMessages } from '../src/memory-review/prompt.ts'

const R = reviewBy('b1'), at = '2026-11-10T01:00:00.000Z'
const CUR: MemoryItem[] = [
  { id: 'ng01', text: 'Gọi tôi là anh Minh', by: 'user:lan', at },
  { id: 'bc01', text: 'Thích báo cáo dạng bảng', by: R, at },
  { id: 'gi01', text: 'Gửi báo cáo trước 9 giờ sáng', by: R, at },
]
const opts = { botId: 'b1', secretValues: ['Bi-mat#2026'] }

test('parseOps: lấy JSON trong chữ; không có ops dạng mảng là hỏng', () => {
  expect(parseOps('{"ops":[]}')).toEqual([])
  expect(parseOps('Đây: {"ops":[{"op":"add","text":"A"}]} xong')).toEqual([{ op: 'add', text: 'A' }])
  expect(parseOps('không có')).toBeNull()
  expect(parseOps('{"ops":"x"}')).toBeNull()
  expect(parseOps('{"ops":[')).toBeNull()
})

test('checkOps: thêm, sửa, xoá mục tự nhớ; mục người dặn không sửa, không xoá', () => {
  const r = checkOps([
    { op: 'add', text: 'Thích báo cáo gạch đầu dòng ngắn' },
    { op: 'update', id: 'bc01', text: 'Thích gạch đầu dòng' },
    { op: 'delete', id: 'gi01' },
    { op: 'update', id: 'ng01', text: 'Gọi tôi là sếp' },
    { op: 'delete', id: '[ng01]' },
  ], CUR, opts)
  expect(r.ops).toEqual([
    { op: 'add', id: expect.stringMatching(/^[a-z0-9]{4}$/), text: 'Thích báo cáo gạch đầu dòng ngắn' },
    { op: 'update', id: 'bc01', text: 'Thích gạch đầu dòng', before: 'Thích báo cáo dạng bảng' },
    { op: 'delete', id: 'gi01', text: 'Gửi báo cáo trước 9 giờ sáng' },
  ])
  expect(r.items.map((i) => i.text)).toEqual(['Gọi tôi là anh Minh', 'Thích gạch đầu dòng', 'Thích báo cáo gạch đầu dòng ngắn'])
  expect(r.dropped.map((d) => d.why)).toEqual(['mục không phải tự nhớ', 'mục không phải tự nhớ'])
  // Không đụng mảng đầu vào.
  expect(CUR[1]!.text).toBe('Thích báo cáo dạng bảng')
})

test('checkOps: bỏ thao tác giống bí mật, quá 300 ký tự; quá 5 thao tác bỏ phần thừa; xuống dòng gộp', () => {
  const r = checkOps([
    { op: 'add', text: 'Mật khẩu email: abc' },
    { op: 'add', text: 'Khoá là sk-abcdefghijklmnop' },
    { op: 'add', text: 'Nhớ giúp Bi-mat#2026' },
    { op: 'add', text: 'x'.repeat(301) },
    { op: 'add', text: 'Thích\nbáo cáo ngắn' },
    { op: 'add', text: 'thừa' },
  ], CUR, opts)
  expect(r.ops).toEqual([{ op: 'add', id: expect.any(String), text: 'Thích báo cáo ngắn' }])
  expect(r.dropped.map((d) => d.why)).toEqual(['quá 5 thao tác', 'giống bí mật', 'giống bí mật', 'giống bí mật', 'quá 300 ký tự'])
})

test('checkOps: thao tác lạ, không đổi gì, có <!--, đổi một mục hai lần, không có mục', () => {
  const r = checkOps([
    { op: 'move', id: 'x' },
    { op: 'update', id: 'bc01', text: 'Thích báo cáo dạng bảng' },
    { op: 'add', text: 'a <!-- b' },
    { op: 'update', id: 'gi01', text: 'Trước 8 giờ' },
    { op: 'delete', id: 'gi01' },
  ], CUR, opts)
  expect(r.dropped.map((d) => d.why)).toEqual(['thao tác lạ', 'không đổi gì', 'nội dung có <!--', 'mục đã đổi trong lượt này'])
  expect(checkOps([{ op: 'delete', id: 'khong' }, { op: 'add' }], CUR, opts).dropped.map((d) => d.why)).toEqual(['không có mục này', 'thiếu nội dung'])
})

test('tổng mục tự nhớ quá 8.000 ký tự thì bỏ các add, giữ update; mục người dặn không tính', () => {
  const big: MemoryItem[] = Array.from({ length: 27 }, (_, i) => ({ id: `m${String(i).padStart(3, '0')}`, text: 'x'.repeat(295), by: R, at }))
  const r = checkOps([{ op: 'update', id: 'm000', text: 'y '.repeat(147).trim() }, { op: 'add', text: 'z '.repeat(20).trim() }], big, opts)
  expect(r.ops.map((o) => o.op)).toEqual(['update'])
  expect(r.dropped.map((d) => d.why)).toEqual(['memory tự nhớ quá 8.000 ký tự'])
  const mine = big.map((i) => ({ ...i, by: 'user:lan' }))
  expect(checkOps([{ op: 'add', text: 'z '.repeat(20).trim() }], mine, opts).ops).toHaveLength(1)
})

test('mẫu câu bí mật tiếng Việt, dạng khoá, giá trị trong kho', () => {
  for (const s of ['mật khẩu là 123', 'Mật khẩu: abc', 'pass là x', 'password: y', 'mã OTP 4421', 'mã xác nhận 99', 'Mã xác thực', 'Mã PIN thẻ', 'số thẻ 4111', 'Số tài khoản 0123', 'CVV 123', 'seed phrase', 'private key', 'ghp_abcdefghijklmnopqrstuvwxyz',
    'Pass wifi là 123', 'password wifi: abc', 'mật  khẩu là 1', 'Private  Key', 'mật khẩu'.normalize('NFD') + ' là 1', 'mat khau la 123', 'so tai khoan 1', 'ma OTP 123', 'private-key', 'privatekey', 'mã số OTP 1', 'mật khẩu wifi phòng họp tầng ba là x', 'mật\u00a0khẩu là 1', 'số\u200b thẻ 4111'])
    expect(secretHit(s, []), s).toBe(true)
  for (const s of ['Thích báo cáo ngắn', 'Gửi báo cáo trước 9 giờ', 'Mã số thuế công ty là chuyện của kế toán', 'Thích pass bóng nhanh'])
    expect(secretHit(s, []), s).toBe(false)
  expect(secretHit('Ghi Bi-mat#2026 vào', ['Bi-mat#2026'])).toBe(true)
  expect(secretHit('ab', ['ab'])).toBe(false)
  expect(VI_SECRET).toHaveLength(8)
})

test('clean bóc hậu tố (tự nhớ)', () => {
  expect(checkOps([{ op: 'add', text: 'Thích bảng (tự nhớ)' }], CUR, opts).ops[0]).toMatchObject({ text: 'Thích bảng' })
})

test('F8: clean bóc hậu tố hạn "(hết …)" model chép từ danh sách, cả khi đứng trước (tự nhớ)', () => {
  expect(checkOps([{ op: 'add', text: 'Hội chợ cuối tuần (hết 2026-11-30)' }], CUR, opts).ops[0]).toMatchObject({ text: 'Hội chợ cuối tuần' })
  expect(checkOps([{ op: 'add', text: 'Hội chợ tháng 12 (hết 2026-12-30) (tự nhớ)' }], CUR, opts).ops[0]).toMatchObject({ text: 'Hội chợ tháng 12' })
})

test('reviewMessages: tin người dùng cắt 4.000 ký tự, câu trả lời 1.500, mục tự nhớ có dấu (tự nhớ)', () => {
  const [sys, user] = reviewMessages({ userTexts: ['a'.repeat(4100), 'Báo cáo dài quá'], botReply: 'b'.repeat(1600), items: CUR })
  expect(sys).toEqual({ role: 'system', content: REVIEW_SYSTEM })
  expect(user!.content).toContain(`[1] ${'a'.repeat(4000)}…`)
  expect(user!.content).not.toContain('a'.repeat(4001))
  expect(user!.content).toContain('[2] Báo cáo dài quá')
  expect(user!.content).toContain(`${'b'.repeat(1500)}…`)
  expect(user!.content).not.toContain('b'.repeat(1501))
  expect(user!.content).toContain('[ng01] Gọi tôi là anh Minh\n[bc01] Thích báo cáo dạng bảng (tự nhớ)\n[gi01] Gửi báo cáo trước 9 giờ sáng (tự nhớ)')
  expect(reviewMessages({ userTexts: ['x'], botReply: '', items: [] })[1]!.content).toContain('Memory hiện có:\n(trống)')
  for (const s of ['thay cho:', 'tối đa 5 thao tác', '"rối quá, tôi thích đơn giản"', 'dán từ chỗ khác', 'mật khẩu, mã, số thẻ, khoá', '(tự nhớ)'])
    expect(REVIEW_SYSTEM).toContain(s)
})

test('NC7: het_han hợp lệ thì gắn exp; sai dạng, đã qua hay quá 3 năm thì bỏ thao tác; update không có het_han giữ hạn cũ', () => {
  const cur = [{ id: 'km01', text: 'Sale 11/11', by: 'review:b1', at: '2026-11-01T00:00:00.000Z', exp: '2026-11-30' }]
  const r = checkOps([
    { op: 'add', text: 'Hội chợ tới thứ Sáu', het_han: '2026-11-28' },
    { op: 'add', text: 'Sự kiện cũ', het_han: '2026-11-01' },
    { op: 'add', text: 'Hạn lạ', het_han: '28/11' },
    { op: 'update', id: 'km01', text: 'Sale 11/11 giảm 25%' },
  ], cur, { secretValues: [], today: '2026-11-24' })
  expect(r.ops).toEqual([
    { op: 'add', id: expect.any(String), text: 'Hội chợ tới thứ Sáu', exp: '2026-11-28' },
    { op: 'update', id: 'km01', text: 'Sale 11/11 giảm 25%', before: 'Sale 11/11' },
  ])
  expect(r.items.find((i) => i.id === 'km01')!.exp).toBe('2026-11-30')
  expect(r.dropped.map((d) => d.why)).toEqual(['hạn sai', 'hạn sai'])
})

test('NC7: thêm hay sửa có nội dung khớp chủ đề "Đã quên" thì bỏ với lý do chủ đề đã quên', () => {
  const r = checkOps([{ op: 'add', text: 'Chủ shop hay uống cà phê sữa đá buổi sáng' }, { op: 'add', text: 'Thích báo cáo ngắn' }], [], { secretValues: [], today: '2026-11-24', forgotten: ['cà phê sữa đá'] })
  expect(r.ops.map((o) => o.text)).toEqual(['Thích báo cáo ngắn'])
  expect(r.dropped.map((d) => d.why)).toEqual([FORGOTTEN_WHY])
})

test('NC7: lời dặn tự nhớ có hôm nay, hạn của mục, danh sách "Đã quên"; vẫn mở đầu bằng câu nhận diện model phụ', () => {
  const m = reviewMessages({ userTexts: ['Tuần này anh bận'], botReply: '', items: [{ id: 'km01', text: 'Sale', exp: '2026-11-30' }], forgotten: ['cà phê sữa đá'], today: '2026-11-24' })
  expect(m[0]!.content.startsWith('Bạn rà một lượt trò chuyện')).toBe(true)
  expect(m[0]!.content).toContain('het_han')
  expect(m[1]!.content).toContain('Hôm nay: 2026-11-24')
  expect(m[1]!.content).toContain('[km01] Sale (hết 2026-11-30)')
  expect(m[1]!.content).toContain('Người dùng đã bảo quên, không ghi lại các chủ đề sau:\n- cà phê sữa đá')
})
