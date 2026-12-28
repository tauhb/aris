import { describe, expect, it } from 'vitest'
import { FORMULA_LIMITS, FormulaError, foldFn, parseFormula, type Node } from '../src/formula/index.ts'
import { FN_NAMES, suggestFn } from '../src/formula/names.ts'

const err = (src: string): FormulaError => {
  try { parseFormula(src) } catch (e) { if (e instanceof FormulaError) return e; throw e }
  throw new Error('không ném lỗi: ' + src)
}
// rút gọn cây thành chuỗi s-expression để so
const sx = (n: Node): string => {
  switch (n.t) {
    case 'num': return String(n.v)
    case 'str': return JSON.stringify(n.v)
    case 'bool': return n.v ? 'T' : 'F'
    case 'var': return `{${n.ref.stepId}|${n.ref.path.join('.')}}`
    case 'field': return `[${n.key}]`
    case 'un': return `(neg ${sx(n.a)})`
    case 'bin': return `(${n.op} ${sx(n.a)} ${sx(n.b)})`
    case 'call': return `(${n.fn} ${n.args.map(sx).join(' ')})`
  }
}
const p = (s: string) => sx(parseFormula(s))

describe('formula parse', () => {
  it('thứ tự ưu tiên', () => {
    expect(p('1+2*3')).toBe('(+ 1 (* 2 3))')
    expect(p('1-2-3')).toBe('(- (- 1 2) 3)')
    expect(p('-2^2')).toBe('(neg (^ 2 2))')
    expect(p('2^3^2')).toBe('(^ 2 (^ 3 2))')
    expect(p('2^-1')).toBe('(^ 2 (neg 1))')
    expect(p('"a"&1+2')).toBe('(& "a" (+ 1 2))')
    expect(p('1+2>3&"x"')).toBe('(> (+ 1 2) (& 3 "x"))')
    expect(p('(1+2)*3%4')).toBe('(% (* (+ 1 2) 3) 4)')
    expect(p('1<>2')).toBe('(<> 1 2)')
    expect(p('1<=2')).toBe('(<= 1 2)')
    expect(p('1.5*2')).toBe('(* 1.5 2)')
  })
  it('dấu = đầu công thức bỏ qua', () => {
    expect(p('=1+2')).toBe('(+ 1 2)')
    expect(p('  = 1+2')).toBe('(+ 1 2)')
  })
  it('hàm: không phân biệt hoa thường, dấu, NFC/NFD', () => {
    const a = p('NẾU(1>0;"a";"b")')
    expect(a).toBe('(NEU (> 1 0) "a" "b")')
    expect(p('nếu(1>0;"a";"b")')).toBe(a)
    expect(p('NEU(1>0;"a";"b")')).toBe(a)
    expect(p('NẾU(1>0;"a";"b")'.normalize('NFD'))).toBe(a)
    expect(p('làm_tròn(1.5)')).toBe('(LAM_TRON 1.5)')
    expect(p('Hôm_nay()')).toBe('(HOM_NAY )')
    expect(p('ĐỊNH_DẠNG_NGÀY(1)')).toBe('(DINH_DANG_NGAY 1)')
    expect(foldFn('đẾm')).toBe('DEM')
  })
  it('hằng đúng/sai', () => {
    expect(p('ĐÚNG')).toBe('T')
    expect(p('sai')).toBe('F')
    expect(p('đúng'.normalize('NFD'))).toBe('T')
  })
  it('chuỗi', () => {
    expect(p('""')).toBe('""')
    expect(p('"a""b"')).toBe('"a\\"b"')
    expect(p('"{{x.y}} ; ["')).toBe('"{{x.y}} ; ["')
  })
  it('biến và trường', () => {
    expect(p('{{s_ab12cd34.values.Tên cột}}')).toBe('{s_ab12cd34|values.Tên cột}')
    expect(p('{{Bước "lạ"; 1.x}}+1')).toBe('(+ {Bước "lạ"; 1|x} 1)')
    expect(p('{{run.ma}}')).toBe('{run|ma}')
    expect(p('[tong]*2')).toBe('(* [tong] 2)')
    expect(p('[ tong ]')).toBe('[tong]')
    const n = parseFormula('GHÉP({{a.b}};[k])')
    expect(n.t === 'call' && n.args.map((x) => x.t)).toEqual(['var', 'field'])
  })
  it('vị trí lỗi', () => {
    expect(err('1+').at).toBe(2)
    expect(err('NẾU(1;').at).toBe(6)
    expect(err('1 + #').at).toBe(4)
    expect(err('1 $ 2').at).toBe(2)
    expect(err('1 2').at).toBe(2)
    expect(err('(1+2').at).toBe(4)
    expect(err('1+"abc').at).toBe(2)
    expect(err('').message).toMatch(/trống/)
    expect(err('{{a.b').at).toBe(0)
    expect(err('[]').at).toBe(0)
    expect(err('abc').at).toBe(0)
    expect(err('=1+*2').at).toBe(3)
  })
  it('hàm lạ có gợi ý', () => {
    const e = err('NEUU(1;2;3)')
    expect(e.at).toBe(0)
    expect(e.message).toContain('NẾU')
    expect(err('TONGG(1)').message).toContain('TỔNG')
    expect(err('XYZXYZXYZ(1)').message).not.toContain('Có phải')
    expect(suggestFn('LAM_TRON')).toBe('LÀM_TRÒN')
    expect(FN_NAMES).toContain('ĐỊNH_DẠNG_NGÀY')
  })
  it('trần', () => {
    expect(err('1+'.repeat(250) + '1').message).toMatch(/nút/) // 501 nút
    expect(parseFormula('1+'.repeat(249) + '1').t).toBe('bin') // 499 nút
    expect(parseFormula('"a"' + '&"a"'.repeat(40)).t).toBe('bin') // chuỗi trái dài không bị trần sâu
    expect(parseFormula('GHÉP(' + '1+'.repeat(40) + '1)').t).toBe('call')
    const wide = (n: number) => 'GHÉP(' + Array(n).fill('1').join(';') + ')'
    expect(parseFormula(wide(499)).t).toBe('call') // 500 nút
    expect(err(wide(500)).message).toMatch(/nút/) // 501 nút
    const nest = (n: number) => '('.repeat(n) + '1' + ')'.repeat(n)
    expect(parseFormula(nest(32)).t).toBe('num')
    expect(err(nest(33)).message).toMatch(/tầng/)
    expect(err(nest(2000)).message).toMatch(/dài|tầng/)
    const call = (n: number) => 'NẾU('.repeat(n) + '1' + ')'.repeat(n)
    expect(parseFormula(call(32)).t).toBe('call')
    expect(err(call(33)).message).toMatch(/tầng/)
    expect(parseFormula('-'.repeat(32) + '1').t).toBe('un')
    expect(err('-'.repeat(33) + '1').message).toMatch(/tầng/)
    expect(parseFormula('1' + '^1'.repeat(32)).t).toBe('bin')
    expect(err('1' + '^1'.repeat(33)).message).toMatch(/tầng/)
    const mix = (n: number) => '(-'.repeat(n) + '1' + ')'.repeat(n)
    expect(parseFormula(mix(16)).t).toBe('un')
    expect(err(mix(17)).message).toMatch(/tầng/)
    expect(err('('.repeat(1500)).message).toMatch(/tầng/)
    expect(err('"' + 'a'.repeat(FORMULA_LIMITS.src - 1) + '"').message).toMatch(/dài/) // 2001
    expect(parseFormula('"' + 'a'.repeat(FORMULA_LIMITS.src - 2) + '"').t).toBe('str') // 2000
  })
  it('biến: chặn dạng độc hại', () => {
    const t0 = performance.now()
    expect(err('{{a' + ' '.repeat(1990) + '{}}').at).toBe(0)
    expect(performance.now() - t0).toBeLessThan(500)
    expect(err('{{' + 'a'.repeat(301) + '}}').at).toBe(0)
    expect(err('{{a}b}}').at).toBe(0)
    expect(parseFormula('{{' + 'a'.repeat(100) + '.x}}').t).toBe('var')
  })
  it('số, khoảng trắng, ký tự lạ, tên hàm lạ', () => {
    expect(err('9'.repeat(400)).message).toMatch(/Số quá lớn/)
    expect(p('1 + 2')).toBe('(+ 1 2)')
    expect(p(' =1')).toBe('1')
    expect(err('1+😀').message).toContain('😀')
    expect(err('1+😀').message).not.toContain('\ud83d"')
    expect(err('A'.repeat(100) + '(1)').message.length).toBeLessThan(120)
    expect(err('ĐÚNG(1)').message).not.toContain('Có phải')
    expect(err('sai(1)').message).not.toContain('Có phải')
  })
})
