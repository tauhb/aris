import { describe, expect, it } from 'vitest'
import { FormulaError, parseFormula, FN_NAMES, foldFn, type Node } from '../src/formula/index.ts'
import { FUNCTIONS, evalFields, evalFormula, getPath, type EvalScope, type Val } from '../src/formula/eval.ts'
import { parseVnNumber, parseVnDate } from '../src/vn-values.ts'

const NOW = new Date('2026-12-03T10:30:00Z') // 17:30 giờ Việt Nam
const mk = (data: Record<string, unknown> = {}, fields: Record<string, Val> = {}): EvalScope => ({
  vars: (ref) => (Object.hasOwn(data, ref.stepId) ? getPath(data[ref.stepId], ref.path) : undefined),
  fields: new Map(Object.entries(fields)),
  now: NOW,
  timezone: 'Asia/Ho_Chi_Minh',
})
const run = (src: string, data: Record<string, unknown> = {}, fields: Record<string, Val> = {}): Val => evalFormula(parseFormula(src), mk(data, fields))
const err = (src: string, data: Record<string, unknown> = {}): FormulaError => {
  try { run(src, data) } catch (e) { if (e instanceof FormulaError) return e; throw e }
  throw new Error('không ném lỗi: ' + src)
}
const rows = [
  { ten: 'An', tuoi: 30, tien: 100 },
  { ten: 'Bình', tuoi: 25, tien: 250 },
  { ten: 'An', tuoi: 41, tien: null },
]

describe('toán tử và kiểu', () => {
  it('số học, thứ tự, % và ^', () => {
    expect(run('1+2*3')).toBe(7)
    expect(run('(1+2)*3')).toBe(9)
    expect(run('7%3')).toBe(1)
    expect(run('2^10')).toBe(1024)
    expect(run('-2^2')).toBe(-4)
    expect(run('10/4')).toBe(2.5)
  })
  it('chia 0, số không hữu hạn, sai kiểu là lỗi', () => {
    expect(err('1/0').message).toMatch(/chia/i)
    expect(err('5%0').message).toMatch(/chia/i)
    expect(err('10^1000').message).toMatch(/hữu hạn|quá lớn/)
    expect(err('ĐÚNG+1').message).toMatch(/số/)
  })
  it('chữ thành số chỉ khi dạng sạch; + với chữ không phải số là lỗi', () => {
    expect(run('"12"+1')).toBe(13)
    expect(run('"12.5"*2')).toBe(25)
    expect(err('"1.250.000"+1').message).toMatch(/SỐ/)
    expect(err('"abc"+1').message).toMatch(/&/)
    expect(run('SỐ("1.250.000")')).toBe(1250000)
  })
  it('& coi rỗng là chuỗi rỗng', () => {
    expect(run('"a"&"b"')).toBe('ab')
    expect(run('"a"&{{x.v}}', { x: { v: null } })).toBe('a')
    expect(run('"n="&5&ĐÚNG')).toBe('n=5ĐÚNG')
  })
  it('so sánh: chữ không phân biệt hoa thường, số với chữ số theo số', () => {
    expect(run('"An"="AN"')).toBe(true)
    expect(run('"An"<>"Bình"')).toBe(true)
    expect(run('5="5"')).toBe(true)
    expect(run('10>"9"')).toBe(true)
    expect(run('5="abc"')).toBe(false)
    expect(run('"2026-01-31"<"2026-02-01"')).toBe(true)
    expect(run('1<=1')).toBe(true)
    expect(err('ĐÚNG<1').message).toMatch(/so sánh/)
  })
})

describe('logic', () => {
  it('NẾU, VÀ, HOẶC, KHÔNG', () => {
    expect(run('NẾU(1<2;"a";"b")')).toBe('a')
    expect(run('NẾU(1>2;"a")')).toBeNull()
    expect(run('VÀ(ĐÚNG;SAI)')).toBe(false)
    expect(run('HOẶC(SAI;ĐÚNG)')).toBe(true)
    expect(run('KHÔNG(SAI)')).toBe(true)
    expect(err('NẾU(1;2;3)').message).toMatch(/ĐÚNG/)
    expect(err('KHÔNG("x")').message).toMatch(/ĐÚNG/)
  })
  it('NẾU chỉ tính nhánh được chọn (nhánh kia chia 0)', () => {
    expect(run('NẾU(ĐÚNG;1;1/0)')).toBe(1)
    expect(run('NẾU(SAI;1/0;2)')).toBe(2)
    expect(run('VÀ(SAI;1/0=1)')).toBe(false)
    expect(run('CHỌN(1;"a";1/0)')).toBe('a')
  })
  it('RỖNG và NẾU_RỖNG chịu biến thiếu', () => {
    expect(run('RỖNG({{x.v}})', { x: {} })).toBe(true)
    expect(run('RỖNG({{x.v}})', { x: { v: '  ' } })).toBe(true)
    expect(run('RỖNG({{x.v}})', { x: { v: 'a' } })).toBe(false)
    expect(run('RỖNG({{x.v}})', { x: { v: [] } })).toBe(true)
    expect(run('NẾU_RỖNG({{x.v}};"mặc định")', { x: {} })).toBe('mặc định')
    expect(run('NẾU_RỖNG({{x.v}};"mặc định")', { x: { v: 'ok' } })).toBe('ok')
    expect(err('{{x.v}}+1', { x: {} }).message).toMatch(/chưa có/)
    expect(err('RỖNG(1/0)').message).toMatch(/chia/i)
  })
  it('CHỌN', () => {
    expect(run('CHỌN(2;"a";"b";"c")')).toBe('b')
    expect(err('CHỌN(4;"a";"b")').message).toMatch(/CHỌN/)
  })
})

describe('số', () => {
  it('LÀM_TRÒN nửa ra xa 0', () => {
    expect(run('LÀM_TRÒN(2.5)')).toBe(3)
    expect(run('LÀM_TRÒN(-2.5)')).toBe(-3)
    expect(run('LÀM_TRÒN(1.005;2)')).toBe(1.01)
    expect(run('LÀM_TRÒN(1234;-2)')).toBe(1200)
    expect(err('LÀM_TRÒN("x")').message).toMatch(/số/)
  })
  it('TUYỆT_ĐỐI, NHỎ_NHẤT, LỚN_NHẤT, SỐ', () => {
    expect(run('TUYỆT_ĐỐI(-3)')).toBe(3)
    expect(run('NHỎ_NHẤT(3;1;2)')).toBe(1)
    expect(run('LỚN_NHẤT(3;1;2)')).toBe(3)
    expect(run('LỚN_NHẤT(LẤY({{r.rows}};"tuoi"))', { r: { rows } })).toBe(41)
    expect(run('SỐ("1,5")')).toBe(1.5)
    expect(err('NHỎ_NHẤT()').message).toMatch(/tham số/)
    expect(err('SỐ("abc")').message).toMatch(/SỐ/)
    expect(err('LỚN_NHẤT(LẤY({{r.rows}};"ten"))', { r: { rows } }).message).toMatch(/số/)
  })
})

describe('chữ', () => {
  it('GHÉP, CẮT, TRÁI, PHẢI, DÀI', () => {
    expect(run('GHÉP("a";1;"b")')).toBe('a1b')
    expect(run('CẮT("abcdef";2;3)')).toBe('bcd')
    expect(run('CẮT("abcdef";4)')).toBe('def')
    expect(run('TRÁI("abcdef";2)')).toBe('ab')
    expect(run('PHẢI("abcdef";2)')).toBe('ef')
    expect(run('DÀI("Việt")')).toBe(4)
    expect(err('CẮT("abc";0)').message).toMatch(/CẮT/)
    expect(err('TRÁI("abc";-1)').message).toMatch(/TRÁI/)
  })
  it('HOA, THƯỜNG, THAY, CHỨA, CHỮ', () => {
    expect(run('HOA("đạt")')).toBe('ĐẠT')
    expect(run('THƯỜNG("ĐẠT")')).toBe('đạt')
    expect(run('THAY("a-b-c";"-";"+")')).toBe('a+b+c')
    expect(run('THAY("abc";"b";"$&")')).toBe('a$&c')
    expect(run('CHỨA("Xin Chào";"chào")')).toBe(true)
    expect(run('CHỨA("abc";"x")')).toBe(false)
    expect(run('CHỮ(12.5)')).toBe('12.5')
    expect(err('THAY("abc";"";"x")').message).toMatch(/THAY/)
    expect(err('CHỮ(LẤY({{r.rows}};"ten"))', { r: { rows } }).message).toMatch(/chữ/)
  })
  it('TÁCH và NỐI', () => {
    expect(run('TÁCH("a,b,c";",")')).toEqual(['a', 'b', 'c'])
    expect(run('NỐI(TÁCH("a,b";",");" | ")')).toBe('a | b')
    expect(run('NỐI(LẤY({{r.rows}};"ten"))', { r: { rows } })).toBe('An, Bình, An')
    expect(err('TÁCH("abc";"")').message).toMatch(/TÁCH/)
    expect(err('NỐI("abc")').message).toMatch(/danh sách/)
  })
})

describe('ngày', () => {
  it('HÔM_NAY và BÂY_GIỜ theo giờ của bước', () => {
    expect(run('HÔM_NAY()')).toBe('2026-12-03')
    expect(run('BÂY_GIỜ()')).toBe('2026-12-03T10:30:00.000Z')
    const late = { ...mk(), now: new Date('2026-12-03T18:30:00Z') }
    expect(evalFormula(parseFormula('HÔM_NAY()'), late)).toBe('2026-12-04')
  })
  it('NGÀY, NGÀY_THÊM, THÁNG_THÊM', () => {
    expect(run('NGÀY(2026;2;5)')).toBe('2026-02-05')
    expect(run('NGÀY("05/02/2026")')).toBe('2026-02-05')
    expect(run('NGÀY_THÊM("2026-12-30";5)')).toBe('2027-01-04')
    expect(run('NGÀY_THÊM("2026-03-01";-1)')).toBe('2026-02-28')
    expect(run('THÁNG_THÊM("2026-01-31";1)')).toBe('2026-02-28')
    expect(run('THÁNG_THÊM("2026-11-15";3)')).toBe('2027-02-15')
    expect(run('THÁNG_THÊM("2026-03-31";-1)')).toBe('2026-02-28')
    expect(err('NGÀY(2026;2;30)').message).toMatch(/NGÀY/)
    expect(err('NGÀY_THÊM("abc";1)').message).toMatch(/ngày/)
    expect(err('THÁNG_THÊM("2026-01-01";1.5)').message).toMatch(/số nguyên/)
  })
  it('SỐ_NGÀY theo ngày lịch ở múi giờ', () => {
    expect(run('SỐ_NGÀY("2026-12-01";"2026-12-25")')).toBe(24)
    expect(run('SỐ_NGÀY("2026-12-25";"2026-12-01")')).toBe(-24)
    // 2026-12-01T20:00Z = 03:00 ngày 2 ở VN
    expect(run('SỐ_NGÀY("2026-12-01T20:00:00Z";"2026-12-03")')).toBe(1)
    expect(err('SỐ_NGÀY("a";"2026-12-03")').message).toMatch(/ngày/)
  })
  it('ĐỊNH_DẠNG_NGÀY', () => {
    expect(run('ĐỊNH_DẠNG_NGÀY("2026-12-03")')).toBe('03/12/2026')
    expect(run('ĐỊNH_DẠNG_NGÀY("2026-12-03T10:30:00Z";"dd/mm/yyyy HH:MM")')).toBe('03/12/2026 17:30')
    expect(run('ĐỊNH_DẠNG_NGÀY("2026-12-03";"yy-mm-dd")')).toBe('26-12-03')
    expect(err('ĐỊNH_DẠNG_NGÀY("x")').message).toMatch(/ngày/)
  })
  it('giây, phút, giờ của mốc trước 1970 (âm) không ra số âm', () => {
    // Múi giờ cũ của Việt Nam lệch theo năm, nên chỉ kiểm phút và giây (không phụ thuộc múi giờ).
    expect(run('ĐỊNH_DẠNG_NGÀY("1969-12-31T23:59:30Z";"HH:mm:ss")')).toMatch(/^\d\d:59:30$/)
    expect(run('ĐỊNH_DẠNG_NGÀY("1960-06-15T00:00:01Z";"ss")')).toBe('01')
    expect(run('ĐỊNH_DẠNG_NGÀY("1969-12-31T23:00:59+00:00";"ss")')).toBe('59')
  })
})

describe('tiền và danh sách', () => {
  it('TIỀN', () => {
    expect(run('TIỀN(1250000)')).toBe('1.250.000 đ')
    expect(run('TIỀN(-999.5)')).toBe('-1.000 đ')
    expect(run('TIỀN(0)')).toBe('0 đ')
    expect(err('TIỀN("x")').message).toMatch(/số/)
  })
  it('ĐẾM, TỔNG, TRUNG_BÌNH', () => {
    const d = { r: { rows } }
    expect(run('ĐẾM({{r.rows}})', d)).toBe(3)
    expect(run('ĐẾM({{r.nope}})', { r: { nope: null } })).toBe(0)
    expect(run('TỔNG(LẤY({{r.rows}};"tien"))', d)).toBe(350)
    expect(run('TỔNG(1;2;3)')).toBe(6)
    expect(run('TRUNG_BÌNH(LẤY({{r.rows}};"tuoi"))', d)).toBe(32)
    expect(err('TỔNG(TÁCH("1,2,x";","))').message).toMatch(/số/)
    expect(err('TRUNG_BÌNH(TÁCH("";"x"))').message).toMatch(/chia/i)
    expect(err('ĐẾM(5)').message).toMatch(/danh sách/)
  })
  it('LẤY và LỌC', () => {
    const d = { r: { rows } }
    expect(run('LẤY({{r.rows}};"ten")', d)).toEqual(['An', 'Bình', 'An'])
    expect(run('LẤY({{r.rows}};1)', d)).toEqual(rows[0])
    expect(run('LẤY(LẤY({{r.rows}};2);"ten")', d)).toBe('Bình')
    expect(run('ĐẾM(LỌC({{r.rows}};"ten";"=";"an"))', d)).toBe(2)
    expect(run('LẤY(LỌC({{r.rows}};"tuoi";">";26);"ten")', d)).toEqual(['An', 'An'])
    expect(run('ĐẾM(LỌC({{r.rows}};"tuoi";"<=";30))', d)).toBe(2)
    expect(run('ĐẾM(LỌC({{r.rows}};"ten";"<>";"An"))', d)).toBe(1)
    expect(run('ĐẾM(LỌC({{r.rows}};"ten";"chứa";"ìn"))', d)).toBe(1)
    expect(run('ĐẾM(LỌC({{r.rows}};"tien";">=";100))', d)).toBe(2) // dòng rỗng bị bỏ
    expect(err('LỌC({{r.rows}};"ten";"~";"a")', d).message).toMatch(/LỌC/)
    expect(err('LẤY({{r.rows}};"ten";1)', d).message).toMatch(/tham số/)
    expect(err('LỌC(5;"a";"=";1)').message).toMatch(/danh sách/)
  })
})

describe('an toàn với dữ liệu không tin cậy', () => {
  const evil = JSON.parse('{"__proto__":{"y":"hack"},"constructor":"c","ten":"An"}') as Record<string, unknown>
  it('{{x.__proto__.y}} và {{x.constructor.name}} không đọc được chuỗi thừa kế', () => {
    expect(run('RỖNG({{x.__proto__.y}})', { x: { a: 1 } })).toBe(true)
    expect(run('RỖNG({{x.constructor.name}})', { x: { a: 1 } })).toBe(true)
    expect(err('{{x.__proto__.y}}', { x: { a: 1 } }).message).toMatch(/chưa có/)
    expect(err('{{x.constructor}}', { x: { a: 1 } }).message).toMatch(/chưa có/)
  })
  it('LẤY(ds;"constructor") ra rỗng, không ra hàm', () => {
    expect(run('LẤY({{r.rows}};"constructor")', { r: { rows } })).toEqual([null, null, null])
    expect(run('LẤY({{r.rows}};"__proto__")', { r: { rows } })).toEqual([null, null, null])
    expect(run('LẤY(LẤY({{r.rows}};1);"toString")', { r: { rows } })).toBeNull()
    expect(run('ĐẾM(LỌC({{r.rows}};"constructor";"=";"x"))', { r: { rows } })).toBe(0)
  })
  it('khoá own `__proto__` trong dữ liệu vẫn là dữ liệu, không đổi nguyên mẫu', () => {
    expect(run('LẤY({{x.o}};"ten")', { x: { o: evil } })).toBe('An')
    const out = run('{{x.o}}', { x: { o: evil } }) as Record<string, Val>
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype)
    expect(({} as Record<string, unknown>).y).toBeUndefined()
    expect(Object.hasOwn(out, '__proto__')).toBe(true)
  })
  it('giá trị biến là =1+1 hay "{{run.ma}}" giữ nguyên chữ', () => {
    expect(run('{{x.v}}', { x: { v: '=1+1' } })).toBe('=1+1')
    expect(run('{{x.v}}&"!"', { x: { v: '"{{run.ma}}"' } })).toBe('"{{run.ma}}"!')
    expect(run('LẤY({{x.v}};"a")', { x: { v: [{ a: '{{run.ma}}' }] } })).toEqual(['{{run.ma}}'])
    expect(run('HOA({{x.v}})', { x: { v: 'NẾU(1;2;3)' } })).toBe('NẾU(1;2;3)')
  })
  it('giá trị biến không phải JSON hợp lệ bị từ chối, không ném lỗi lạ', () => {
    for (const bad of [NaN, Infinity, () => 1, Symbol('x'), 10n]) {
      expect(err('{{x.v}}', { x: { v: bad } })).toBeInstanceOf(FormulaError)
    }
    const cyc: Record<string, unknown> = {}
    cyc.self = cyc
    expect(err('{{x.v}}', { x: { v: cyc } })).toBeInstanceOf(FormulaError)
    expect(err('{{x.v}}', { x: { v: 'a'.repeat(70_000) } }).message).toMatch(/64 KB/)
  })
  it('lời lỗi không chứa giá trị của khách', () => {
    const secret = 'BI_MAT_9876'
    for (const src of ['{{x.v}}+1', 'SỐ({{x.v}})', 'NGÀY_THÊM({{x.v}};1)', 'LÀM_TRÒN({{x.v}})', '{{x.v}}<1', 'TIỀN({{x.v}})', 'KHÔNG({{x.v}})', 'THÁNG_THÊM({{x.v}};1)', 'ĐỊNH_DẠNG_NGÀY({{x.v}})', 'CHỌN({{x.v}};1)', 'ĐẾM({{x.v}})', 'LẤY({{x.v}};"a")', 'TÁCH({{x.v}};"")']) {
      expect(err(src, { x: { v: secret } }).message).not.toContain(secret)
    }
  })
})

describe('trần', () => {
  it('cây lệch trái ~250 nút tính được (không đặt trần 32 theo độ sâu cây)', () => {
    const src = Array.from({ length: 125 }, () => '1').join('+') // 125 số, 124 phép: ~249 nút, sâu 124
    expect(run(src)).toBe(125)
    expect(run(Array.from({ length: 249 }, () => '1').join('+'))).toBe(249)
  })
  it('10.001 phép tính vượt trần, 10.000 thì qua', () => {
    // cây cân bằng dựng tay: n lá = 2n-1 nút, mỗi nút 1 phép (vượt trần 500 nút của parser nên không đi qua parser)
    const tree = (n: number): Node => (n === 1 ? { t: 'num', v: 1, at: 0 } : { t: 'bin', op: '+', a: tree(n >> 1), b: tree(n - (n >> 1)), at: 0 })
    expect(evalFormula(tree(5000), mk())).toBe(5000) // 9999 phép
    expect(() => evalFormula(tree(5001), mk())).toThrow(/10\.000/) // 10.001 phép
  })
  it('vòng lặp trong hàm tính vào trần phép tính', () => {
    const big = Array.from({ length: 1000 }, (_, i) => ({ k: i }))
    const one = 'ĐẾM(LỌC({{r.rows}};"k";">=";0))'
    expect(run(`${one}+${one}`, { r: { rows: big } })).toBe(2000)
    expect(err(Array.from({ length: 12 }, () => one).join('+'), { r: { rows: big } }).message).toMatch(/10\.000/)
  })
  it('cây rất sâu dựng tay không làm tràn ngăn xếp', () => {
    let a: Node = { t: 'num', v: 1, at: 0 }
    for (let i = 0; i < 200_000; i++) a = { t: 'un', op: '-', a, at: 0 }
    expect(() => evalFormula(a, mk())).toThrow(FormulaError)
  })
  it('GHÉP vượt 64 KB dừng trước khi cấp phát', () => {
    const big = 'x'.repeat(40_000)
    const e = err('GHÉP({{x.a}};{{x.a}})', { x: { a: big } })
    expect(e.message).toMatch(/64 KB/)
    expect(err('{{x.a}}&{{x.a}}', { x: { a: big } }).message).toMatch(/64 KB/)
    expect(run('GHÉP({{x.a}};"y")', { x: { a: big } })).toHaveLength(40_001)
  })
  it('THAY làm dài chuỗi vượt 64 KB thì dừng, THAY nhiều chỗ tính vào trần', () => {
    const src = 'x' + 'y'.repeat(1000) + 'x'
    expect(err('THAY({{x.a}};"x";{{x.r}})', { x: { a: src, r: 'b'.repeat(60_000) } }).message).toMatch(/64 KB/)
    expect(run('DÀI(THAY({{x.a}};"x";{{x.r}}))', { x: { a: 'x' + 'y'.repeat(1000), r: 'b'.repeat(60_000) } })).toBe(61_000)
    const many = 'a,'.repeat(9000)
    expect(err('THAY({{x.a}};",";";")&THAY({{x.a}};",";";")', { x: { a: many } }).message).toMatch(/phép tính/)
  })
  it('TÁCH ra quá 1000 phần tử là lỗi, trước khi tạo', () => {
    expect(err('TÁCH({{x.a}};",")', { x: { a: 'a,'.repeat(1500) } }).message).toMatch(/1000/)
    expect(run('ĐẾM(TÁCH({{x.a}};","))', { x: { a: 'a,'.repeat(999) + 'a' } })).toBe(1000)
  })
  it('danh sách 1001 phần tử bị từ chối khi đọc biến', () => {
    const list = Array.from({ length: 1001 }, (_, i) => i)
    expect(err('ĐẾM({{x.l}})', { x: { l: list } }).message).toMatch(/1000/)
    expect(run('ĐẾM({{x.l}})', { x: { l: list.slice(0, 1000) } })).toBe(1000)
  })
  it('NỐI ghép dài quá 64 KB dừng', () => {
    const l = Array.from({ length: 1000 }, () => 'x'.repeat(100))
    expect(err('NỐI({{x.l}};"-")', { x: { l } }).message).toMatch(/64 KB/)
  })
  it('ngày quá xa hoặc số lớn là lỗi', () => {
    expect(err('NGÀY_THÊM("9999-12-31";1)').message).toBeTruthy()
    expect(err('THÁNG_THÊM("2026-01-01";100000)').message).toBeTruthy()
  })
})

describe('trường và evalFields', () => {
  const f = (key: string, name: string, formula: string) => ({ key, name, formula })
  const sc: Omit<EvalScope, 'fields'> = { vars: mk({ x: { n: 5 } }).vars, now: NOW, timezone: 'Asia/Ho_Chi_Minh' }
  it('trường sau dùng [key] của trường trước', () => {
    const out = evalFields([f('a', 'Gốc', '{{x.n}}*2'), f('b', 'Gấp đôi', '[a]*2'), f('c', 'Chữ', '"v"&[b]')], sc)
    expect(out).toEqual({ a: 10, b: 20, c: 'v20' })
  })
  it('dùng [key] trước khi có là lỗi có tên trường, không có giá trị', () => {
    let e: FormulaError | undefined
    try { evalFields([f('b', 'Gấp đôi', '[a]*2'), f('a', 'Gốc', '1')], sc) } catch (x) { e = x as FormulaError }
    expect(e).toBeInstanceOf(FormulaError)
    expect(e!.message).toContain('Gấp đôi')
    expect(e!.message).toMatch(/\[a\]/)
    let e2: FormulaError | undefined
    try { evalFields([f('a', 'Chia', '{{x.n}}/0')], { ...sc, vars: mk({ x: { n: 98765 } }).vars }) } catch (x) { e2 = x as FormulaError }
    expect(e2!.message).toContain('Chia')
    expect(e2!.message).not.toContain('98765')
  })
  it('lỗi cú pháp cũng mang tên trường', () => {
    expect(() => evalFields([f('a', 'Hỏng', '1+')], sc)).toThrow(/Hỏng/)
  })
  it('key như constructor, __proto__, toString an toàn', () => {
    const out = evalFields([f('constructor', 'C', '1'), f('__proto__', 'P', '2'), f('toString', 'T', '[constructor]+[__proto__]')], sc)
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype)
    expect(Object.keys(out)).toEqual(['constructor', '__proto__', 'toString'])
    expect(out.constructor).toBe(1)
    expect(Object.getOwnPropertyDescriptor(out, '__proto__')!.value).toBe(2)
    expect(out.toString).toBe(3)
    expect(JSON.parse(JSON.stringify(out))).toMatchObject({ constructor: 1 })
  })
  it('trùng khoá và quá 30 trường là lỗi', () => {
    expect(() => evalFields([f('a', 'A', '1'), f('a', 'B', '2')], sc)).toThrow(FormulaError)
    expect(() => evalFields(Array.from({ length: 31 }, (_, i) => f(`k${i}`, `T${i}`, '1')), sc)).toThrow(/30/)
    expect(evalFields([], sc)).toEqual({})
  })
})

describe('FUNCTIONS và vn-values', () => {
  it('đủ mọi hàm của parser, đúng tên, min <= max, có mô tả', () => {
    expect(FUNCTIONS.map((x) => x.name).sort()).toEqual([...FN_NAMES].sort())
    for (const x of FUNCTIONS) {
      expect(x.min).toBeLessThanOrEqual(x.max)
      expect(x.max).toBeLessThan(1000)
      expect(typeof x.args).toBe('string')
      expect(x.desc.length).toBeGreaterThan(5)
    }
  })
  it('mỗi hàm gọi sai số tham số báo lỗi có tên hàm', () => {
    for (const x of FUNCTIONS) {
      if (x.min > 0) expect(() => run(`${foldFn(x.name)}()`)).toThrow(FormulaError)
      if (x.max < 99) {
        const args = Array.from({ length: x.max + 1 }, () => '1').join(';')
        expect(() => run(`${foldFn(x.name)}(${args})`)).toThrow(x.name)
      }
    }
  })
  it('parseVnNumber/parseVnDate từ contracts', () => {
    expect(parseVnNumber('1.234.567')).toBe(1234567)
    expect(parseVnNumber('abc')).toBeNull()
    expect(parseVnDate('03/12/2026 09:05')).toEqual({ day: '2026-12-03', time: { hh: 9, mm: 5 } })
  })
})

describe('fuzz', () => {
  // hạt cố định
  let seed = 123456789
  const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32 }
  const pick = <T,>(a: readonly T[]): T => a[Math.floor(rnd() * a.length)]!
  const pieces = ['1', '0', '2.5', '"a"', '"2026-01-31"', '""', 'ĐÚNG', 'SAI', '{{x.n}}', '{{x.s}}', '{{x.l}}', '{{x.o}}', '{{x.nope}}', '[a]', '+', '-', '*', '/', '%', '^', '&', '=', '<>', '<', '>=', '(', ')', ';', ' ', ...FN_NAMES.map((n) => `${n}(`)]
  const data = { x: { n: 5, s: 'chuỗi', l: [1, 2, 3], o: { a: 1 }, nope: null } }
  const sc = mk(data, { a: 7 })
  const fuzzOk = (src: string) => {
    try { evalFormula(parseFormula(src), sc) } catch (e) {
      expect(e).toBeInstanceOf(FormulaError)
      expect((e as Error).message).not.toMatch(/nội bộ/)
    }
  }
  it('2000 chuỗi ký tự ngẫu nhiên: chỉ ném FormulaError', () => {
    for (let i = 0; i < 2000; i++) {
      let s = ''
      const n = 1 + Math.floor(rnd() * 40)
      for (let j = 0; j < n; j++) s += String.fromCharCode(32 + Math.floor(rnd() * 95)) + (rnd() < 0.1 ? pick(['"', '{{', '}}', 'Đ', 'ế', '[']) : '')
      fuzzOk(s)
    }
  })
  it('2000 công thức ráp từ mảnh hợp lệ: chỉ ném FormulaError', () => {
    for (let i = 0; i < 2000; i++) {
      let s = ''
      const n = 1 + Math.floor(rnd() * 14)
      for (let j = 0; j < n; j++) s += pick(pieces)
      fuzzOk(s)
    }
  })
})

describe('vòng sửa 1', () => {
  const tbl = Array.from({ length: 1000 }, (_, i) => ({ id: `r${i}`, values: { a: i, b: i % 7, c: `t${i % 3}`, d: 'x', e: i * 2 } }))
  const T = { b: { rows: tbl, first: tbl[0] } }
  it('C1: dòng {id, values} đọc cột trong values; own col thắng; constructor/__proto__ rỗng', () => {
    expect(run('LẤY(LẤY({{b.rows}};2);"a")', T)).toBe(1)
    expect(run('LẤY({{b.first}};"c")', T)).toBe('t0')
    expect(run('LẤY({{b.first}};"id")', T)).toBe('r0')
    expect(run('LẤY(LỌC({{b.rows}};"a";"<";3);"id")', T)).toEqual(['r0', 'r1', 'r2'])
    expect(run('LẤY({{b.first}};"constructor")', T)).toBeNull()
    expect(run('LẤY({{b.first}};"__proto__")', T)).toBeNull()
    expect(run('ĐẾM(LỌC({{b.rows}};"constructor";"=";"x"))', T)).toBe(0)
    expect(run('LẤY({{r.rows}};"ten")', { r: { rows } })).toEqual(['An', 'Bình', 'An'])
    const own = [{ id: 'z', a: 'ngoài', values: { a: 'trong' } }]
    expect(run('LẤY({{r.rows}};"a")', { r: { rows: own } })).toEqual(['ngoài'])
  })
  it('I1: dữ liệu 1000 dòng x 5 cột qua nhiều LỌC không cháy trần phép tính', () => {
    const q = 'TỔNG(LẤY(LỌC(LỌC(LỌC({{b.rows}};"a";">=";0);"b";"<";5);"c";"<>";"t9");"e"))+ĐẾM({{b.rows}})'
    expect(typeof run(q, T)).toBe('number')
    const one = 'ĐẾM(LỌC({{b.rows}};"a";">=";0))'
    expect(run(Array.from({ length: 5 }, () => one).join('+'), T)).toBe(5000)
  })
  it('I1: ngân sách dữ liệu riêng: 100.000 giá trị, 1.000.000 ký tự', () => {
    const wide = Array.from({ length: 1000 }, () => Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`k${i}`, i])))
    expect(err('ĐẾM({{w.rows}})', { w: { rows: wide } }).message).toMatch(/dữ liệu/i)
    const long = Array.from({ length: 1000 }, () => 'x'.repeat(2000))
    expect(err('ĐẾM({{w.rows}})', { w: { rows: long } }).message).toMatch(/dữ liệu/i)
  })
  it('I1: đọc lại cùng biến chỉ tính một lần vào ngân sách, và chung giữa các trường', () => {
    const rowsOk = Array.from({ length: 1000 }, () => Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`k${i}`, i]))) // ~61k giá trị
    const sc: Omit<EvalScope, 'fields'> = { vars: mk({ w: { rows: rowsOk }, v: { rows: rowsOk } }).vars, now: NOW, timezone: 'Asia/Ho_Chi_Minh' }
    const f = (key: string, formula: string) => ({ key, name: key, formula })
    expect(evalFields([f('a', 'ĐẾM({{w.rows}})'), f('b', 'ĐẾM({{w.rows}})+1')], sc)).toEqual({ a: 1000, b: 1001 })
    expect(() => evalFields([f('a', 'ĐẾM({{w.rows}})'), f('b', 'ĐẾM({{v.rows}})')], sc)).toThrow(/dữ liệu/i)
    expect(run('ĐẾM({{w.rows}})+ĐẾM({{w.rows}})+ĐẾM({{w.rows}})', { w: { rows: rowsOk } })).toBe(3000)
  })
  it('I2: so chuỗi có trần chi phí', () => {
    const big = 'x'.repeat(60_000)
    const rs = Array.from({ length: 1000 }, (_, i) => ({ t: `dòng ${i}` }))
    const t0 = Date.now()
    expect(err('ĐẾM(LỌC({{r.rows}};"t";"=";{{r.big}}))', { r: { rows: rs, big } }).message).toMatch(/phép tính/)
    expect(Date.now() - t0).toBeLessThan(2000)
    expect(err('CHỨA("abc";{{r.big}})', { r: { big } }).message).toMatch(/1000/)
    expect(err('THAY("abc";{{r.big}};"x")', { r: { big } }).message).toMatch(/1000/)
    expect(err('TÁCH("abc";{{r.big}})', { r: { big } }).message).toMatch(/1000/)
    expect(err('ĐẾM(LỌC({{r.rows}};"t";"chứa";{{r.big}}))', { r: { rows: rs, big } }).message).toMatch(/1000/)
    expect(err('ĐẾM(LỌC({{r.rows}};"t";"chứa";""))', { r: { rows: rs } }).message).toMatch(/rỗng/)
    expect(err('CHỨA("abc";"")').message).toMatch(/rỗng/)
    const text = 'y'.repeat(60_000)
    expect(err(Array.from({ length: 4 }, () => 'DÀI({{r.t}})+DÀI(HOA({{r.t}}))+DÀI(TRÁI({{r.t}};5))+DÀI(PHẢI({{r.t}};5))').join('+'), { r: { t: text } }).message).toMatch(/phép tính/)
    expect(run('{{r.t}}={{r.t}}', { r: { t: text } })).toBe(true)
  })
  it('I3: ĐỊNH_DẠNG_NGÀY không phân biệt hoa thường, mm sau giờ là phút', () => {
    const d = '2026-12-03T10:30:00Z'
    expect(run(`ĐỊNH_DẠNG_NGÀY("${d}";"dd/MM/yyyy")`)).toBe('03/12/2026')
    expect(run(`ĐỊNH_DẠNG_NGÀY("${d}";"DD/MM/YYYY")`)).toBe('03/12/2026')
    expect(run(`ĐỊNH_DẠNG_NGÀY("${d}";"dd/mm/yyyy HH:mm")`)).toBe('03/12/2026 17:30')
    expect(run(`ĐỊNH_DẠNG_NGÀY("${d}";"hh:mm dd-mm-yy")`)).toBe('17:30 03-12-26')
    expect(run(`ĐỊNH_DẠNG_NGÀY("${d}";"'ngày' dd 'tháng' mm")`)).toBe('ngày 03 tháng 12')
    expect(err(`ĐỊNH_DẠNG_NGÀY("${d}";"dd/m/yyyy")`).message).toMatch(/kiểu ngày/i)
    expect(err(`ĐỊNH_DẠNG_NGÀY("${d}";"ddd")`).message).toMatch(/kiểu ngày/i)
    expect(err(`ĐỊNH_DẠNG_NGÀY("${d}";"h")`).message).toMatch(/kiểu ngày/i)
    expect(FUNCTIONS.find((x) => x.name === 'ĐỊNH_DẠNG_NGÀY')!.desc).not.toMatch(/M hoa/)
  })
  it('I4: so ngày ISO có múi giờ với ngày thuần theo ngày lịch ở timezone', () => {
    // 2026-12-02T18:00Z = 01:00 ngày 3 ở Việt Nam
    expect(run('"2026-12-02T18:00:00.000Z"="2026-12-03"')).toBe(true)
    expect(run('"2026-12-03"="2026-12-02T18:00:00.000Z"')).toBe(true)
    expect(run('"2026-12-02T18:00:00.000Z">"2026-12-02"')).toBe(true)
    expect(run('"2026-12-02T18:00:00.000Z"<"2026-12-03"')).toBe(false)
    expect(run('"2026-12-02T18:00:00Z"="2026-12-03T01:00:00+07:00"')).toBe(true)
    expect(run('"2026-12-02T18:00:00Z"<"2026-12-03T02:00:00+07:00"')).toBe(true)
    const d = [{ at: '2026-12-02T18:00:00.000Z' }, { at: '2026-12-02T10:00:00.000Z' }]
    expect(run('ĐẾM(LỌC({{r.rows}};"at";"=";"2026-12-03"))', { r: { rows: d } })).toBe(1)
    expect(run('ĐẾM(LỌC({{r.rows}};"at";">=";"2026-12-03"))', { r: { rows: d } })).toBe(1)
  })
  it('minor: số nguyên, số 15 chữ số, không dạng e', () => {
    expect(run('LÀM_TRÒN(9007199254740991)')).toBe(9007199254740991)
    expect(run('LÀM_TRÒN(12345678901234567)')).toBe(12345678901234567)
    expect(run('CHỮ(0.1+0.2)')).toBe('0.3')
    expect(run('CHỮ(9007199254740991)')).toBe('9007199254740991')
    expect(run('CHỮ(1e21)'.replace('1e21', '10^21'))).toBe('1000000000000000000000')
    expect(run('CHỮ(10^-7)')).toBe('0.0000001')
    expect(run('0.1+0.2=0.3')).toBe(true)
    expect(run('9007199254740991=9007199254740992')).toBe(false)
  })
  it('minor: LỌC chứa với ô danh sách, rỗng trim, code point, NFC', () => {
    const r = [{ tags: ['a', 'b'] }, { tags: ['c'] }, { tags: 'xyz' }]
    expect(run('ĐẾM(LỌC({{r.rows}};"tags";"chứa";"b"))', { r: { rows: r } })).toBe(1)
    expect(run('"  "=""')).toBe(true)
    expect(run('DÀI("😀a")')).toBe(2)
    expect(run('TRÁI("😀a";1)')).toBe('😀')
    expect(run('PHẢI("a😀";1)')).toBe('😀')
    expect(run('CẮT("😀ab";2;1)')).toBe('a')
    const nfd = 'Việt'.normalize('NFD')
    expect(run('DÀI({{x.v}})', { x: { v: nfd } })).toBe(4)
    expect(run('TÁCH({{x.v}};"ệ")', { x: { v: nfd } })).toEqual(['Vi', 't'])
    expect(run('THAY({{x.v}};"ệ";"e")', { x: { v: nfd } })).toBe('Viet')
    expect(FUNCTIONS.find((x) => x.name === 'SỐ')!.desc).toMatch(/12%/)
  })
  it('minor: lỗi từ s.vars bọc lại, bí mật trong dòng bảng không lọt vào lời lỗi', () => {
    const sc: EvalScope = { ...mk(), vars: () => { throw new FormulaError('BI_MAT_1 lộ', 0) } }
    expect(() => evalFormula(parseFormula('{{x.v}}'), sc)).toThrow('Không đọc được biến.')
    const secret = 'BI_MAT_9876'
    const rs = [{ id: 'r1', values: { ten: secret, tien: secret } }]
    for (const src of ['TỔNG(LẤY({{r.rows}};"tien"))', 'LẤY({{r.rows}};"tien")+1', 'SỐ(LẤY(LẤY({{r.rows}};1);"ten"))', 'LỌC({{r.rows}};"tien";"<";LẤY(LẤY({{r.rows}};1);"ten"))+1', 'NGÀY(LẤY(LẤY({{r.rows}};1);"ten"))', 'TIỀN(LẤY(LẤY({{r.rows}};1);"ten"))']) {
      expect(err(src, { r: { rows: rs } }).message).not.toContain(secret)
    }
  })
})

describe('vòng sửa 2', () => {
  const rows2 = Array.from({ length: 1000 }, (_, i) => ({
    id: `r${i}`,
    values: {
      ngay: new Date(Date.UTC(2026, 10, 1) + i * 3_600_000 * 7).toISOString(),
      ten: i % 4 === 0 ? 'Khách Nguyễn Văn A' : i % 4 === 1 ? 'Khách Trần Thị B' : 'Đối tác Lê Văn C',
      n: i, m: i % 5, s: `k${i % 3}`,
    },
  }))
  const D = { b: { rows: rows2 } }
  const timed = <T,>(f: () => T): { v: T; ms: number } => { const t = Date.now(); const v = f(); return { v, ms: Date.now() - t } }
  it('1000 dòng, hai LỌC ngày ISO có giờ, qua trần và nhanh', () => {
    const { v, ms } = timed(() => run('TỔNG(LẤY(LỌC(LỌC({{b.rows}};"ngay";">=";"2026-11-05T00:00:00+07:00");"ngay";"<=";"2026-11-20T00:00:00+07:00");"n"))', D))
    expect(typeof v).toBe('number')
    expect(ms).toBeLessThan(2000)
  })
  it('1000 dòng, hai LỌC chứa chữ rồi TỔNG', () => {
    const { v, ms } = timed(() => run('TỔNG(LẤY(LỌC(LỌC({{b.rows}};"ten";"chứa";"khách");"ten";"chứa";"văn");"n"))', D))
    expect(v).toBe(Array.from({ length: 250 }, (_, k) => k * 4).reduce((a, b) => a + b, 0))
    expect(ms).toBeLessThan(2000)
  })
  it('1000 dòng, 3 LỌC chữ ngắn + LẤY + TỔNG', () => {
    const { v } = timed(() => run('TỔNG(LẤY(LỌC(LỌC(LỌC({{b.rows}};"s";"=";"k0");"m";"<";3);"n";">=";0);"n"))', D))
    expect(typeof v).toBe('number')
  })
  it('val 64 KB x 1000 dòng vẫn lỗi trần nhanh', () => {
    const big = 'x'.repeat(60_000)
    const { ms } = timed(() => err('ĐẾM(LỌC({{b.rows}};"ten";"=";{{r.big}}))', { b: D.b, r: { big } }))
    expect(ms).toBeLessThan(200)
    const e2 = timed(() => err('ĐẾM(LỌC({{b.rows}};"ten";"<>";{{r.big}}))', { b: D.b, r: { big } }))
    expect(e2.ms).toBeLessThan(200)
  })
  it('CHỨA danh sách: fold val một lần, có tick, đúng kết quả', () => {
    expect(run('CHỨA({{l.v}};"A")', { l: { v: ['a', 'b'] } })).toBe(true)
    expect(run('CHỨA({{l.v}};"z")', { l: { v: ['a', 'b'] } })).toBe(false)
    const l = Array.from({ length: 1000 }, () => 'y'.repeat(60))
    const big = 'x'.repeat(30_000)
    expect(err('CHỨA({{l.v}};{{l.big}})', { l: { v: l, big } }).message).toMatch(/phép tính/)
    const r = [{ t: ['a', 'B'] }, { t: ['c'] }]
    expect(run('ĐẾM(LỌC({{r.rows}};"t";"chứa";"b"))', { r: { rows: r } })).toBe(1)
  })
  it('ĐỊNH_DẠNG_NGÀY: ss, cụm cùng chữ đọc cả cụm, gợi ý nháy đơn', () => {
    const d = '2026-12-03T10:30:45Z'
    expect(run(`ĐỊNH_DẠNG_NGÀY("${d}";"HH:mm:ss")`)).toBe('17:30:45')
    expect(run(`ĐỊNH_DẠNG_NGÀY("${d}";"SS")`)).toBe('45')
    expect(run('ĐỊNH_DẠNG_NGÀY("2026-12-03 08:05:09";"hh:mm:ss")')).toBe('08:05:09')
    expect(run('ĐỊNH_DẠNG_NGÀY("2026-12-03";"ddmmyyyy")')).toBe('03122026')
    for (const f of ['dddd', 'mmmm', 'hhh', 'yyy', 'yyyyy', 'sss']) {
      const e = err(`ĐỊNH_DẠNG_NGÀY("${d}";"${f}")`)
      expect(e.message).toMatch(/nháy đơn/)
      expect(e.message).toContain("'ngày' dd 'tháng' mm")
    }
  })
})
