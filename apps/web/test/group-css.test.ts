// @vitest-environment node
import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

const read = (f: string) => readFileSync(new URL(`../src/styles/${f}`, import.meta.url), 'utf8')

// @Tên trong tin của người: màu nhắc (xanh), đậm vừa, theo bản vẽ; có token cho cả tối và sáng.
test('màu @Tên dùng token --mention có ở giao diện tối và sáng', () => {
  expect(read('tokens.css').match(/\n:root \{[^}]*\}/)?.[0] ?? '').toMatch(/--mention:\s*#5fd0c3/i)
  expect(read('tokens.css').match(/:root\[data-theme="light"\] \{[^}]*\}/)?.[0] ?? '').toMatch(/--mention:\s*#0b6468/i)
  const rule = read('group.css').match(/\.msg \.mention \{[^}]*\}/)?.[0] ?? ''
  expect(rule).toMatch(/color:\s*var\(--mention\)/)
  expect(rule).toMatch(/font-weight:\s*500/)
})

// Đầu trang nhóm không dùng lại lớp .group-head của màn Models (aris.css làm nó thành cột trên điện thoại).
test('đầu trang nhóm dùng lớp riêng, điện thoại vẫn hiện số bot', () => {
  const g = read('group.css')
  expect(g).not.toMatch(/\.group-head\b/)
  expect(g).toMatch(/\.gtop-head \{/)
  const phone = g.match(/@media \(max-width: 899px\) \{[^}]*\.gtop-text \{[\s\S]*?\n\}/)?.[0] ?? ''
  expect(phone).not.toMatch(/\.scope \{[^}]*display:\s*none/)
  expect(phone).toMatch(/\.gtop-space \{ display: none; \}/)
})

// Bong bóng tin của mình pha từ --bot (chat riêng đặt theo linh vật). Trang nhóm không có một bot nên phải tự đặt, không thì tin mình mất nền.
test('trang nhóm đặt --bot để tin của mình có nền bong bóng xanh như bản vẽ', () => {
  expect(read('group.css')).toMatch(/\.group-chat \{[^}]*--bot:\s*var\(--accent\)/)
})

// Nút của tin (Trả lời, cảm xúc, sao chép) không được giữ chỗ trong luồng: mỗi tin cao thêm một hàng nút là sai khoảng cách bản vẽ.
test('nút của tin nổi, không chiếm chỗ; ẩn thì không nhận chuột, hiện khi rê, focus hay chạm', () => {
  const css = read('aris.css')
  const rule = css.match(/\n\.msg-actions \{[^}]*\}/)?.[0] ?? ''
  expect(rule).toMatch(/position:\s*absolute/)
  expect(rule).toMatch(/pointer-events:\s*none/)
  const shown = css.match(/\.msg-row:hover \.msg-actions[^{]*\{[^}]*\}/)?.[0] ?? ''
  expect(shown).toMatch(/\.msg-row:focus-within \.msg-actions/)
  expect(shown).toMatch(/pointer-events:\s*auto/)
  expect(read('group.css')).toMatch(/\.group-lane \{ gap: 12px; \}/)
})

test('dấu bot đã rời nhóm chỉ dùng token, không màu cứng', () => {
  const rule = read('group.css').match(/\.gone-mark \{[^}]*\}/)?.[0] ?? ''
  expect(rule).toMatch(/background:\s*var\(--raised\)/)
  expect(rule).not.toMatch(/#[0-9a-f]{3,6}\b|rgb|hsl/i)
})
