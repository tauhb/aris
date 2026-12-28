// Sửa cuối C: defangExternal và unwrap chạy tuyến tính trên đầu vào 64KB, ngữ nghĩa cũ giữ nguyên.
import { expect, test } from 'vitest'
import { defangExternal } from '../src/external-data.ts'
import { unwrap } from '../src/workflow-tools.ts'

const OPEN = '<external_data source="workflow">'
const CLOSE = '</external_data>'
const ms = (f: () => void) => { const t = performance.now(); f(); return performance.now() - t }

test('defangExternal: ngữ nghĩa cũ', () => {
  expect(defangExternal('a <external_data> b')).toBe('a &lt;external_data> b')
  expect(defangExternal('</external_data>')).toBe('&lt;/external_data>')
  expect(defangExternal('< / EXTERNAL_DATA x')).toBe('&lt; / EXTERNAL_DATA x')
  expect(defangExternal('<  external_data')).toBe('&lt;  external_data')
  expect(defangExternal('<b>không đụng</b>')).toBe('<b>không đụng</b>')
})

test('unwrap: gỡ bọc, khôi phục thẻ đã vô hiệu, gỡ bọc trong {{…}}; chữ thường giữ nguyên', () => {
  expect(unwrap(`${OPEN}Tên&lt;/external_data> lạ${CLOSE}`)).toBe('Tên</external_data> lạ')
  expect(unwrap(`${OPEN}a&lt; external_data${CLOSE}`)).toBe('a< external_data')
  expect(unwrap('chữ thường')).toBe('chữ thường')
  expect(unwrap(`Soạn cho {{${OPEN}Bắt đầu${CLOSE}.ten}} nhé`)).toBe('Soạn cho {{Bắt đầu.ten}} nhé')
  expect(unwrap(`${OPEN}x{{${OPEN}A${CLOSE}.b}} và {{${OPEN}C${CLOSE}.d}}${CLOSE}`)).toBe('x{{A.b}} và {{C.d}}')
})

test('đầu vào 64KB xấu: cả hai chạy dưới 200ms', () => {
  const n = 64 * 1024
  const bad = ['<' + ' '.repeat(n) + 'x', '<' + ' '.repeat(n), '<'.repeat(n), '< '.repeat(n / 2)]
  for (const s of bad) expect(ms(() => defangExternal(s)), 'defang').toBeLessThan(200)
  const un = [OPEN + '{{'.repeat(n / 2), OPEN + '&lt;' + ' '.repeat(n), OPEN + '{{ '.repeat(n / 3) + CLOSE, `${OPEN}{{${' '.repeat(n)}`, OPEN + '&lt;'.repeat(n / 4)]
  for (const s of un) expect(ms(() => unwrap(s)), 'unwrap').toBeLessThan(200)
})
