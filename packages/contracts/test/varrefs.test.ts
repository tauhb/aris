// Review cuối A (I1): quét biến {{…}} tuyến tính, cùng ngữ nghĩa với regex cũ nhưng không ReDoS.
import { describe, expect, it } from 'vitest'
import { replaceVars, scanVars, varsIn } from '../src/varrefs.ts'

// Regex cũ, giữ làm chuẩn so sánh (chỉ dùng trên chuỗi ngắn).
const OLD = String.raw`\{\{\s*([^{}.\s][^{}.]*?)\s*((?:\.[^{}.]+)*)\s*\}\}`
const oldScan = (t: string) => [...t.matchAll(new RegExp(OLD, 'g'))].map((m) => ({ index: m.index!, raw: m[0], head: m[1]!, rest: m[2]! }))

describe('scanVars tương đương regex cũ', () => {
  const cases = ['{{a}}', '{{ a }}', '{{a.b}}', '{{ a . b }}', '{{Tên bước.a.b}}', '{{a.b.c }}', '{{a. }}', '{{a..b}}', '{{a.}}', '{{.a}}', '{{ . }}', '{{}}', '{{ }}', '{{a b}}', '{{ a b . c d }}',
    '{{a{{b}}', '{{{a}}', '{{a}}}', '{{a}b}}', 'x{{a}}y{{b.c}}z', '{{a}}{{b}}', '{{a\n.b}}', '{{ run.ma }}', '{{é.ü}}', '{{a.b}', '{a}}', '{{a', '}}{{a}}', '{{{{a}}}}']
  it.each(cases)('%j', (t) => { expect(scanVars(t)).toEqual(oldScan(t)) })
  it('ngẫu nhiên 5000 chuỗi ngắn', () => {
    const alpha = ['{', '}', '.', ' ', 'a', 'b', 'é', '\n', '{{', '}}']
    let seed = 12345
    const rnd = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296
    for (let i = 0; i < 5000; i++) {
      const t = Array.from({ length: Math.floor(rnd() * 12) }, () => alpha[Math.floor(rnd() * alpha.length)]).join('')
      expect(scanVars(t), JSON.stringify(t)).toEqual(oldScan(t))
    }
  })
  it('varsIn và replaceVars dùng cùng kết quả', () => {
    expect(varsIn('a {{ x . y }} b {{run.ma}}')).toEqual([{ raw: '{{ x . y }}', stepId: 'x', path: ['y'] }, { raw: '{{run.ma}}', stepId: 'run', path: ['ma'] }])
    expect(replaceVars('a {{x.y}} b {{z}}', (all, h, rest) => (h === 'x' ? `[${h}${rest}]` : all))).toBe('a [x.y] b {{z}}')
  })
})

describe('không ReDoS', () => {
  const N = 64 * 1024
  const inputs: Array<[string, string]> = [
    ['{{a + khoảng trắng + !{', '{{a' + ' '.repeat(N) + '!{'],
    ['{{ lặp', '{{'.repeat(N / 2)],
    ['{{a. lặp', '{{a.'.repeat(N / 4)],
    ['{{ a  lặp', '{{ a '.repeat(N / 5)],
    ['{{a + dấu chấm dài', '{{a' + '.b'.repeat(N / 2)],
    ['{{a + khoảng trắng + chấm', '{{a' + ' '.repeat(N) + '.'],
  ]
  it.each(inputs)('%s dưới 200 ms', (_n, text) => {
    const t0 = performance.now()
    scanVars(text); varsIn(text); replaceVars(text, (all) => all)
    expect(performance.now() - t0).toBeLessThan(200)
  })
})

describe('parseVnNumber: đầu vào dài', () => {
  it('quá 64 ký tự sau trim thì null, nhanh trên 64KB; ca ngắn giữ nguyên', async () => {
    const { parseVnNumber } = await import('../src/vn-values.ts')
    const n = 64 * 1024
    for (const s of ['1 '.repeat(n / 2), '1' + ' '.repeat(n) + 'x', '1'.repeat(n), '1,'.repeat(n / 2), '1.'.repeat(n / 2)]) {
      const t = performance.now()
      expect(parseVnNumber(s)).toBeNull()
      expect(performance.now() - t).toBeLessThan(200)
    }
    expect(parseVnNumber('1.234.567 đ')).toBe(1234567)
    expect(parseVnNumber('  12,5% ')).toBe(12.5)
    expect(parseVnNumber(' '.repeat(5000) + '7' + ' '.repeat(5000))).toBe(7)
    expect(parseVnNumber('1'.repeat(64))).not.toBeNull()
    expect(parseVnNumber('1'.repeat(65))).toBeNull()
  })
})
