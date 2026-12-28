// @vitest-environment node
import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

const css = (f: string) => readFileSync(new URL(`../src/styles/${f}`, import.meta.url), 'utf8')

// .kn-dlg (500px) và .ng (520px) cùng độ ưu tiên với .src-dlg/.plg-dlg; thứ tự nạp CSS đổi thì hộp hẹp lại (kiểm thật 5E).
test('hộp Thêm nguồn API và Cài plugin thắng .kn-dlg nhờ độ ưu tiên, không nhờ thứ tự nạp', () => {
  expect(css('sources.css')).toMatch(/\.ng\.kn-dlg\.src-dlg \{ width: min\(720px, 100%\); \}/)
  expect(css('plugins.css')).toMatch(/\.ng\.kn-dlg\.plg-dlg \{ width: min\(860px, 100%\); \}/)
})

// Nút đặc bị khoá vẫn mờ khi chuột còn nằm trên nó (hover không đè opacity của :disabled).
test('hover của nút đặc không áp lên nút khoá', () => {
  expect(css('connections.css')).toMatch(/\.kn-btn\.primary:hover:not\(:disabled\) \{ opacity: \.9; \}/)
  expect(css('connections.css')).not.toMatch(/\.kn-btn\.primary:hover \{/)
})

// Điện thoại: tấm toàn màn hình cuộn trong tấm, chân nút dính đáy có vạch ngăn.
test('390: hộp thêm API và cài plugin là tấm toàn màn hình, chân nút dính đáy', () => {
  for (const [f, sel] of [['sources.css', 'src-dlg'], ['plugins.css', 'plg-dlg']] as const) {
    const mobile = css(f).split('@media (max-width: 767px)')[1] ?? ''
    expect(mobile).toMatch(new RegExp(`\\.ng\\.kn-dlg\\.${sel} \\{[^}]*height: 100dvh;[^}]*overflow: auto;`))
    expect(mobile).toMatch(/\.kn-end \{ position: sticky; bottom: 0;[^}]*border-top: 1px solid var\(--rule\);/)
  }
})
