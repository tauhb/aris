import { expect, test } from 'vitest'
import { decide } from '../src/approvals/policy.ts'
import { classify } from '../src/approvals/classify.ts'
import { parseCsv, PLOT_LIMITS, plotDone, rowsOfFile, validatePlot } from '../src/plot.ts'
// @ts-expect-error bridge là JS thuần chạy trong dsh
import { CHILD_TOOLS, PLOT_TOOLS, taintOf } from '../bridge/index.js'

const base = { title: 'Doanh thu', kind: 'bar', x: 'thang', y: 'doanh_thu' }
const rows = [{ thang: 'T1', doanh_thu: 10 }, { thang: 'T2', doanh_thu: '1234.5' }]
const err = (input: unknown, r: unknown = rows) => {
  const v = validatePlot(input, r)
  expect(v.ok).toBe(false)
  return (v as { error: string }).error
}

test('hợp lệ: y nhận số và chuỗi số, thẻ chỉ giữ cột dùng tới', () => {
  const v = validatePlot(base, [{ thang: 'T1', doanh_thu: 10, thua: 'x' }, { thang: 'T2', doanh_thu: '1234.5' }, { thang: 'T3', doanh_thu: ' -0.5 ' }, { thang: 'T4', doanh_thu: '1e3' }])
  expect(v).toEqual({ ok: true, spec: { title: 'Doanh thu', plotKind: 'bar', x: 'thang', y: ['doanh_thu'] }, rows: [
    { thang: 'T1', doanh_thu: 10 }, { thang: 'T2', doanh_thu: 1234.5 }, { thang: 'T3', doanh_thu: -0.5 }, { thang: 'T4', doanh_thu: 1000 },
  ] })
})

test('nhiều y, group, unit, note', () => {
  const v = validatePlot({ ...base, kind: 'stacked_bar', y: ['a', 'b'], group: 'vung', unit: 'triệu', note: 'Số tạm' }, [{ thang: 2024, a: 1, b: 2, vung: 'Bắc' }])
  expect(v).toEqual({ ok: true, spec: { title: 'Doanh thu', plotKind: 'stacked_bar', x: 'thang', y: ['a', 'b'], group: 'vung', unit: 'triệu', note: 'Số tạm' }, rows: [{ thang: 2024, a: 1, b: 2, vung: 'Bắc' }] })
})

test('lỗi: thiếu cột, nói rõ cột nào và các cột có', () => {
  const e = err({ ...base, y: 'loi_nhuan' })
  expect(e).toMatch(/^\[PLOT_BAD_INPUT\] /)
  expect(e).toContain('"loi_nhuan"')
  expect(e).toContain('"doanh_thu"')
  expect(err({ ...base, x: 'ngay' })).toContain('"ngay"')
  expect(err({ ...base, group: 'vung' })).toContain('"vung"')
})

test('lỗi: y không phải số; "1.234" không rõ ngăn nghìn hay thập phân', () => {
  expect(err(base, [{ thang: 'T1', doanh_thu: 'abc' }])).toMatch(/^\[PLOT_BAD_INPUT\] dòng 1, cột "doanh_thu": "abc" không phải số/)
  expect(err(base, [{ thang: 'T1', doanh_thu: '1.234' }])).toContain('ngăn nghìn')
  expect(err(base, [{ thang: 'T1', doanh_thu: '12.345.678' }])).toMatch(/PLOT_BAD_INPUT/)
  expect(err(base, [{ thang: 'T1', doanh_thu: '1,234' }])).toMatch(/không phải số/)
  expect(err(base, [{ thang: 'T1', doanh_thu: true }])).toMatch(/không phải số/)
  // Phần nguyên 0 thì không thể là ngăn nghìn.
  expect(validatePlot(base, [{ thang: 'T1', doanh_thu: '0.125' }]).ok).toBe(true)
})

test('ô y trống: line và area thành null (đường đứt), kiểu khác là lỗi', () => {
  const holes = [{ thang: 'T1', doanh_thu: 1 }, { thang: 'T2', doanh_thu: '' }, { thang: 'T3', doanh_thu: null }, { thang: 'T4' }]
  for (const kind of ['line', 'area']) {
    const v = validatePlot({ ...base, kind }, holes)
    expect(v.ok && v.rows.map((r) => r.doanh_thu)).toEqual([1, null, null, null])
  }
  for (const kind of ['bar', 'stacked_bar', 'dot', 'pie']) expect(err({ ...base, kind }, holes)).toContain('ô trống')
})

test('lỗi: pie nhiều y hoặc có group', () => {
  expect(err({ ...base, kind: 'pie', y: ['a', 'b'] })).toContain('pie chỉ có một cột y')
  expect(err({ ...base, kind: 'pie', group: 'thang2' })).toContain('pie không dùng group')
})

test('lỗi: quá 5.000 dòng, quá 1 MB', () => {
  const many = Array.from({ length: PLOT_LIMITS.rows + 1 }, (_, i) => ({ thang: `T${i}`, doanh_thu: i }))
  expect(err(base, many)).toContain('quá 5000 dòng')
  expect(validatePlot(base, many.slice(0, PLOT_LIMITS.rows)).ok).toBe(true)
  const fat = Array.from({ length: 100 }, (_, i) => ({ thang: `${'x'.repeat(11_000)}${i}`, doanh_thu: i }))
  expect(err({ ...base, rows: fat }, fat)).toContain('1 MB')
  expect(err(base, fat)).toContain('1 MB')
})

test('lỗi: tham số sai', () => {
  expect(err({ ...base, title: '' })).toContain('thiếu title')
  expect(err({ ...base, title: 'x'.repeat(121) })).toContain('120')
  expect(err({ ...base, kind: 'map' })).toContain('kind')
  expect(err({ ...base, y: [] })).toContain('y')
  expect(err({ ...base, y: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] })).toContain('tối đa 6')
  expect(err({ ...base, unit: 'x'.repeat(21) })).toContain('unit')
  expect(err({ ...base, note: 'x'.repeat(201) })).toContain('note')
  expect(err(base, [])).toContain('không có dòng')
  expect(err(base, 'abc')).toContain('mảng')
  expect(err(base, [{ thang: '', doanh_thu: 1 }])).toContain('(x) trống')
})

test('CSV: dòng đầu là tên cột, ngoặc kép, CRLF, BOM, ô thiếu cuối dòng', () => {
  expect(parseCsv('﻿ten,"so, lieu"\r\n"An ""Bé""",1\r\nB\n"dòng\nhai",3\n\n')).toEqual([
    { ten: 'An "Bé"', 'so, lieu': '1' }, { ten: 'B', 'so, lieu': '' }, { ten: 'dòng\nhai', 'so, lieu': '3' },
  ])
  expect(parseCsv('a,b\n1,2,3')).toEqual({ error: expect.stringContaining('nhiều hơn') })
  expect(parseCsv('a,a\n1,2')).toEqual({ error: expect.stringContaining('trùng') })
  expect(parseCsv('a\n"x')).toEqual({ error: expect.stringContaining('ngoặc kép') })
  expect(rowsOfFile('d.json', '[{"a":1}]')).toEqual([{ a: 1 }])
  expect(rowsOfFile('d.json', '{"a":1}')).toEqual({ error: expect.stringContaining('mảng') })
  expect(rowsOfFile('d.txt', 'a\n1')).toEqual([{ a: '1' }])
})

test('câu cho model ngắn, không có bảng', () => {
  expect(plotDone('Doanh thu', 12)).toBe('Đã vẽ biểu đồ "Doanh thu" (12 dòng).')
})

test('bridge: render_plot cố định, mô tả tiếng Anh nói giới hạn 5,000 dòng, bot con có, không nhiễm trừ tệp tải về', () => {
  const [t] = PLOT_TOOLS as Array<{ name: string; call: string; description: string; parameters: { properties: Record<string, unknown>; required: string[] } }>
  expect(t!.name).toBe('render_plot')
  expect(t!.call).toBe('plot.render')
  expect(t!.description).toContain('5,000 rows')
  expect(Object.keys(t!.parameters.properties)).toEqual(['title', 'kind', 'x', 'y', 'group', 'unit', 'note', 'rows', 'file'])
  expect(CHILD_TOOLS.has('render_plot')).toBe(true)
  expect(taintOf('render_plot', { rows: [] })).toBeUndefined()
  expect(taintOf('render_plot', { file: 'bang.csv' })).toBeUndefined()
  expect(taintOf('render_plot', { file: 'Downloads/bang.csv' })).toBe(taintOf('read_file', { path: 'Downloads/bang.csv' }))
})

test('duyệt: render_plot không hỏi, kể cả lượt nhiễm hay chế độ Hỏi; luật Chặn read_file theo đường dẫn chặn cả tệp của render_plot', async () => {
  expect(classify('render_plot')).toBe('internal')
  const ctx = { mode: 'ask' as const, spaceMin: 'never' as const, rules: [], tainted: true, taintSource: 'web', tool: 'render_plot', args: { ...base, rows } }
  expect((await decide(ctx)).verdict).toBe('allow')
  const block = [{ effect: 'block' as const, tool: 'read_file', pattern: '/data/bi-mat' }]
  expect(await decide({ ...ctx, rules: block, args: { ...base, file: '/data/bi-mat/so.csv' } })).toMatchObject({ verdict: 'deny', source: 'rule' })
  expect((await decide({ ...ctx, rules: block, args: { ...base, file: '/data/cong-khai/so.csv' } })).verdict).toBe('allow')
  expect((await decide({ ...ctx, rules: block, tool: 'read_file', args: { path: '/data/bi-mat/so.csv' } })).verdict).toBe('deny')
})

test('kiểm số tuyến tính: chuỗi chữ số 1 MB trả lỗi nhanh, lỗi không lặp lại cả ô', () => {
  const huge = `${'9'.repeat(1 << 20)}x`
  const t0 = performance.now()
  const e = err(base, [{ thang: 'T1', doanh_thu: huge }])
  expect(performance.now() - t0).toBeLessThan(200)
  expect(e).toMatch(/^\[PLOT_BAD_INPUT\] /)
  expect(e.length).toBeLessThan(300)
  // Chuỗi dài nhưng hợp lệ về dạng vẫn bị chặn theo độ dài, không chạy regex.
  expect(err(base, [{ thang: 'T1', doanh_thu: '1'.repeat(1 << 20) }])).toMatch(/PLOT_BAD_INPUT/)
  // Ngăn nghìn dài cũng không lặp lại nguyên văn.
  expect(err(base, [{ thang: 'T1', doanh_thu: `1${'.234'.repeat(50_000)}` }]).length).toBeLessThan(300)
})

test('lỗi nhắc tên cột hay giá trị thì cắt ngắn, danh sách cột tối đa khoảng 1 KB', () => {
  const long = 'c'.repeat(10_000)
  const many = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`${long}${i}`, 1]))
  const e = err({ ...base, x: long, y: 'y' }, [many])
  expect(e.length).toBeLessThan(1500)
  expect(e).toContain('…')
  expect(err(base, [{ thang: long, doanh_thu: 'abc' }]).length).toBeLessThan(300)
  expect(err({ ...base, kind: 'bar' }, [{ thang: 'T1', doanh_thu: 1, [long]: 1 }, { thang: '', doanh_thu: 1 }]).length).toBeLessThan(300)
})

test('chuỗi rỗng ở group, unit, note là không có', () => {
  const v = validatePlot({ ...base, group: '', unit: '', note: '  ' }, rows)
  expect(v).toMatchObject({ ok: true, spec: { title: 'Doanh thu', plotKind: 'bar', x: 'thang', y: ['doanh_thu'] } })
  expect(v.ok && v.spec).not.toHaveProperty('group')
  expect(validatePlot({ ...base, kind: 'pie', group: ' ' }, rows).ok).toBe(true)
})

test('CSV: chữ sau ngoặc kép đóng hay ngoặc kép giữa ô là lỗi; một ô rỗng "" vẫn là một dòng', () => {
  expect(parseCsv('a,b\n"x"y,1')).toEqual({ error: expect.stringContaining('ngoặc kép') })
  expect(parseCsv('a,b\n x"y",1')).toEqual({ error: expect.stringContaining('ngoặc kép') })
  expect(parseCsv('a,b\n "x,y",1')).toEqual({ error: expect.stringContaining('ngoặc kép') })
  expect(parseCsv('a\n""\n1\n\n')).toEqual([{ a: '' }, { a: '1' }])
  expect(parseCsv('a,b\n"x" ,1')).toEqual({ error: expect.stringContaining('ngoặc kép') })
})

test('y trong schema chỉ là mảng tên cột, không anyOf; validatePlot vẫn nhận chuỗi', () => {
  const [t] = PLOT_TOOLS as Array<{ parameters: { properties: Record<string, unknown> } }>
  expect(t!.parameters.properties.y).toEqual({ type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 6 })
  expect(JSON.stringify(PLOT_TOOLS)).not.toContain('anyOf')
  expect(validatePlot(base, rows).ok).toBe(true)
})

test('che bí mật trên thẻ: không đụng plotKind, không gộp hai cột thành một', async () => {
  const { redactPlot } = await import('../src/plot.ts')
  const v = validatePlot({ ...base, kind: 'line', y: ['MAT-1', 'MAT-2'], unit: 'MAT-u' }, [{ thang: 'MAT-x', 'MAT-1': 1, 'MAT-2': 2 }])
  if (!v.ok) throw new Error(v.error)
  const card = { kind: 'plot' as const, id: 'p1', ...v.spec, rows: v.rows, rowCount: v.rows.length }
  const hide = (s: string) => s.replace(/MAT-\w+/g, '***')
  // Hai cột che thành cùng một tên: từ chối, không lặng lẽ mất một cột.
  expect(redactPlot(card, hide)).toEqual({ error: expect.stringContaining('PLOT_BAD_INPUT') })
  const keep = (s: string) => s.replace(/MAT-u/g, '***').replace(/MAT-x/g, '***').replace('line', 'XXX')
  const r = redactPlot(card, keep) as typeof card
  expect(r.plotKind).toBe('line')
  expect(r.kind).toBe('plot')
  expect(r.unit).toBe('***')
  expect(r.rows).toEqual([{ thang: '***', 'MAT-1': 1, 'MAT-2': 2 }])
})

test('cột tên __proto__ và constructor giữ đúng giá trị, không đụng prototype', () => {
  const input = JSON.parse('{"title":"T","kind":"bar","x":"__proto__","y":["constructor"]}')
  const data = JSON.parse('[{"__proto__":"T1","constructor":5},{"__proto__":"T2","constructor":7}]')
  const v = validatePlot(input, data)
  expect(v.ok).toBe(true)
  const out = (v as { rows: Array<Record<string, unknown>> }).rows
  expect(Object.keys(out[0]!)).toEqual(['__proto__', 'constructor'])
  expect(Object.getOwnPropertyDescriptor(out[1]!, '__proto__')?.value).toBe('T2')
  expect(out[1]!.constructor).toBe(7)
})
