import { render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { emptyThread } from '../src/chat/reducer.ts'
import { Transcript } from '../src/shell/Transcript.tsx'
import { PlotCard } from '../src/shell/PlotCard.tsx'
import { axisOf, csvCell, csvOf, slicesOf, fileNameOf, modelOf, noteOf, tableOf, type PlotCardData } from '../src/shell/plotModel.ts'
import { loadPlot } from '../src/shell/plotLib.ts'
import type { Message } from '@aris/contracts'

vi.mock('../src/shell/plotLib.ts', async (orig) => {
  const real = await orig<typeof import('../src/shell/plotLib.ts')>()
  return { loadPlot: vi.fn(real.loadPlot) }
})

const M = ['T5', 'T6', 'T7']
const rev: Record<string, number[]> = { 'Hà Nội': [820, 860, 910], 'Đà Nẵng': [410, 430, 470], 'TP.HCM': [960, 990, 1240] }
const grouped = Object.entries(rev).flatMap(([cn, vs]) => vs.map((v, i) => ({ 'Tháng': M[i]!, 'Chi nhánh': cn, 'Doanh thu': v })))
const card = (o: Partial<PlotCardData> = {}): PlotCardData => ({
  kind: 'plot', id: 'p1', title: 'Doanh thu 6 tháng theo chi nhánh', plotKind: 'line', x: 'Tháng', y: ['Doanh thu'], group: 'Chi nhánh', unit: 'Triệu đồng', note: 'từ doanh-thu.csv',
  rows: grouped, rowCount: grouped.length, ...o,
})
const msg = (id: string, blocks: unknown[]) => ({ id, seq: 1, role: 'system' as const, runId: 'r1', blocks, createdAt: new Date(0), replyToId: null, reactions: [], via: null, rating: null, authorId: null }) as unknown as Message

beforeEach(() => { vi.mocked(loadPlot).mockClear() })
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); delete (URL as { createObjectURL?: unknown }).createObjectURL; delete (URL as { revokeObjectURL?: unknown }).revokeObjectURL })

test('năm kiểu vẽ bằng Plot ra SVG có dữ liệu; bánh tự vẽ bằng SVG', async () => {
  const kinds = [
    { k: 'line', sel: '[aria-label="line"] path, g[aria-label="line"] path' },
    { k: 'area', sel: 'g[aria-label="area"] path' },
    { k: 'bar', sel: 'g[aria-label="bar"] rect' },
    { k: 'stacked_bar', sel: 'g[aria-label="bar"] rect' },
    { k: 'dot', sel: 'g[aria-label="dot"] circle' },
  ] as const
  for (const { k, sel } of kinds) {
    const { container, unmount } = render(<PlotCard card={card({ plotKind: k })} />)
    await waitFor(() => expect(container.querySelector('svg[data-chart]')).toBeTruthy())
    expect(container.querySelectorAll(sel).length, k).toBeGreaterThan(0)
    // Nhãn trục kiểu Việt: 1.000 chứ không phải 1,000.
    expect(container.querySelector('svg[data-chart]')!.textContent, k).toMatch(/1\.000|1\.200|500/)
    unmount()
  }
  const { container } = render(<PlotCard card={card({ plotKind: 'pie', group: undefined, title: 'Chi phí', unit: 'Phần trăm', note: undefined, x: 'Nhóm', y: ['Tiền'], rows: [{ 'Nhóm': 'Lương', 'Tiền': 52 }, { 'Nhóm': 'Thuê văn phòng', 'Tiền': 18 }, { 'Nhóm': 'Marketing', 'Tiền': 14 }, { 'Nhóm': 'Khác', 'Tiền': 16 }], rowCount: 4 })} />)
  const svg = container.querySelector('svg[data-chart]')!
  expect(svg.querySelectorAll('path')).toHaveLength(4)
  expect(svg.textContent).toContain('Lương52%')
  expect(svg.textContent).toContain('Thuê văn phòng18%')
  // Bánh không cần thư viện vẽ.
  expect(loadPlot).toHaveBeenCalledTimes(5)
})

test('thư viện vẽ chỉ tải khi thread có thẻ plot', async () => {
  const text = msg('m1', [{ type: 'text', text: 'chào' }])
  const { rerender, container } = render(<Transcript botName="Tín" botMascot="tron" state={{ ...emptyThread, loaded: true, messages: [text] }} />)
  expect(loadPlot).not.toHaveBeenCalled()
  rerender(<Transcript botName="Tín" botMascot="tron" state={{ ...emptyThread, loaded: true, messages: [text, msg('m2', [{ type: 'card', card: card() }])] }} />)
  expect(loadPlot).toHaveBeenCalledTimes(1)
  await waitFor(() => expect(container.querySelector('#msg-m2 svg[data-chart]')).toBeTruthy())
  expect(screen.getByRole('heading', { name: 'Doanh thu 6 tháng theo chi nhánh' })).toBeTruthy()
})

test('tiêu đề, chú giải và nhãn hiện dạng chữ, không dựng HTML', async () => {
  const evil = card({ title: '<b>x</b>', rows: grouped.map((r) => ({ ...r, 'Chi nhánh': r['Chi nhánh'] === 'Hà Nội' ? '<img src=x onerror=alert(1)>' : r['Chi nhánh'] })) })
  const { container } = render(<PlotCard card={evil} />)
  expect(screen.getByRole('heading').textContent).toBe('<b>x</b>')
  expect(container.querySelector('b')).toBeNull()
  expect(container.querySelector('img')).toBeNull()
  expect(container.querySelector('.plot-legend')!.textContent).toContain('<img src=x onerror=alert(1)>')
  await waitFor(() => expect(container.querySelector('svg[data-chart]')).toBeTruthy())
  expect(container.querySelector('img')).toBeNull()
})

test('ghi chú: đơn vị · số dòng · ghi chú; Xem bảng mở bảng xoay theo nhóm, đổi thành Ẩn bảng', async () => {
  const c = card({ plotKind: 'stacked_bar' })
  render(<PlotCard card={c} />)
  expect(screen.getByText('Triệu đồng · 9 dòng · từ doanh-thu.csv')).toBeTruthy()
  expect(screen.queryByRole('table')).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Xem bảng' }))
  const table = screen.getByRole('table')
  expect([...table.querySelectorAll('th')].map((t) => t.textContent)).toEqual(['Tháng', 'Hà Nội', 'Đà Nẵng', 'TP.HCM'])
  expect([...table.querySelectorAll('tbody tr')].map((r) => [...r.querySelectorAll('td')].map((d) => d.textContent))).toEqual([
    ['T5', '820', '410', '960'], ['T6', '860', '430', '990'], ['T7', '910', '470', '1.240'],
  ])
  expect(screen.getByRole('button', { name: 'Ẩn bảng' }).getAttribute('aria-expanded')).toBe('true')
  await userEvent.click(screen.getByRole('button', { name: 'Ẩn bảng' }))
  expect(screen.queryByRole('table')).toBeNull()
})

function captureDownloads() {
  const blobs: Blob[] = []
  const names: string[] = []
  // jsdom không có URL.createObjectURL: gắn tạm, gỡ ở afterEach.
  Object.assign(URL, { createObjectURL: (b: Blob) => { blobs.push(b); return `blob:${blobs.length}` }, revokeObjectURL: () => {} })
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { names.push(this.download) })
  return { blobs, names }
}

test('Tải CSV: đúng số liệu, ngoặc kép đúng chuẩn, tên tệp từ tiêu đề', async () => {
  const d = captureDownloads()
  const c = card({ title: 'Doanh thu: "quý 3"/2026', plotKind: 'bar', group: undefined, x: 'Tên, đầy đủ', y: ['Số'], rows: [{ 'Tên, đầy đủ': 'Hà "Nội"', 'Số': 1234.5 }, { 'Tên, đầy đủ': 'Dòng\nhai', 'Số': -3 }, { 'Tên, đầy đủ': ' cách', 'Số': 0 }], rowCount: 3 })
  render(<PlotCard card={c} />)
  await userEvent.click(screen.getByRole('button', { name: 'Tải CSV' }))
  expect(d.names).toEqual(['Doanh thu quý 3 2026.csv'])
  expect(d.blobs[0]!.type).toBe('text/csv;charset=utf-8')
  // Có BOM UTF-8 để Excel đọc đúng tiếng Việt (Blob.text() tự bỏ BOM khi giải mã).
  expect([...new Uint8Array(await d.blobs[0]!.arrayBuffer()).slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf])
  const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(await d.blobs[0]!.arrayBuffer())
  expect(text).toBe('\uFEFF"Tên, đầy đủ",Số\r\n"Hà ""Nội""",1234.5\r\n"Dòng\nhai",-3\r\n" cách",0\r\n')
  expect(csvOf(card())).toBe(`\uFEFFTháng,Chi nhánh,Doanh thu\r\n${grouped.map((r) => `${r.Tháng},${r['Chi nhánh']},${r['Doanh thu']}`).join('\r\n')}\r\n`)
})

test('Tải PNG: SVG qua canvas thành blob ảnh, tải về tên theo tiêu đề', async () => {
  const d = captureDownloads()
  const ctx = { scale: vi.fn(), fillRect: vi.fn(), fillText: vi.fn(), drawImage: vi.fn(), measureText: (s: string) => ({ width: s.length * 7 }), fillStyle: '', font: '', textBaseline: '' }
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => ctx as never)
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((cb) => { cb(new Blob(['png'], { type: 'image/png' })) })
  const Img = class { onload: (() => void) | null = null; onerror: (() => void) | null = null; set src(_v: string) { queueMicrotask(() => this.onload?.()) } }
  vi.stubGlobal('Image', Img)
  const { container } = render(<PlotCard card={card()} />)
  await waitFor(() => expect(container.querySelector('svg[data-chart]')).toBeTruthy())
  await waitFor(() => expect((screen.getByRole('button', { name: 'Tải PNG' }) as HTMLButtonElement).disabled).toBe(false))
  await userEvent.click(screen.getByRole('button', { name: 'Tải PNG' }))
  await waitFor(() => expect(d.names).toEqual(['Doanh thu 6 tháng theo chi nhánh.png']))
  expect(d.blobs[0]!.type).toBe('image/svg+xml;charset=utf-8')
  expect(await d.blobs[0]!.text()).toContain('xmlns="http://www.w3.org/2000/svg"')
  expect(d.blobs.at(-1)!.type).toBe('image/png')
  expect(ctx.drawImage).toHaveBeenCalledTimes(1)
  expect(ctx.fillText).toHaveBeenCalledWith('Doanh thu 6 tháng theo chi nhánh', 20, 35)
  vi.unstubAllGlobals()
})

test('rê chuột trên đường: hộp giá trị của mốc gần nhất, số kiểu Việt', async () => {
  const { container } = render(<PlotCard card={card()} />)
  await waitFor(() => expect(container.querySelector('svg[data-chart]')).toBeTruthy())
  const box = container.querySelector('.plot-box') as HTMLElement
  vi.spyOn(box, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: 600, bottom: 240, width: 600, height: 240, x: 0, y: 0, toJSON: () => ({}) })
  const { fireEvent } = await import('@testing-library/react')
  fireEvent.pointerMove(box, { clientX: 590, clientY: 100 })
  const tip = container.querySelector('.plot-tip')!
  expect(tip.querySelector('b')!.textContent).toBe('T7')
  expect(tip.textContent).toContain('TP.HCM1.240')
  expect(container.querySelector('.plot-hair')).toBeTruthy()
  expect(container.querySelectorAll('.plot-mark')).toHaveLength(3)
  fireEvent.pointerLeave(box)
  expect(container.querySelector('.plot-tip')).toBeNull()
})

test('mô hình: kiểu trục, sắp mốc, bảng không nhóm, tên tệp, ghi chú', () => {
  expect(axisOf([1, '2.5', ' 3 '])).toBe('number')
  expect(axisOf(['2026-09', '2026-10-01'])).toBe('date')
  expect(axisOf(['1/9', '8/9'])).toBe('category')
  // Dấu chấm ngăn nghìn kiểu Việt: nhãn chữ, không đọc thành 1,234.
  expect(axisOf(['1.234', '999'])).toBe('category')
  const m = modelOf(card({ group: undefined, y: ['a'], x: 'n', rows: [{ n: '10', a: 1 }, { n: '2', a: 2 }], rowCount: 2 }))
  expect(m.axis).toBe('number')
  expect(m.xs.map((x) => x.label)).toEqual(['2', '10'])
  const b = modelOf(card({ plotKind: 'bar', group: undefined, y: ['a'], x: 'n', rows: [{ n: 10, a: 1 }, { n: 2, a: 2 }], rowCount: 2 }))
  expect(b.axis).toBe('category')
  expect(b.xs.map((x) => x.label)).toEqual(['2', '10'])
  expect(tableOf(card({ group: undefined, y: ['a', 'b'], x: 'n', rows: [{ n: 'x', a: 1, b: null }], rowCount: 1 }))).toEqual({ head: ['n', 'a', 'b'], rows: [['x', 1, null]] })
  expect(fileNameOf('  ', 'png')).toBe('bieu-do.png')
  expect(fileNameOf('a/b\\c', 'csv')).toBe('a b c.csv')
  expect(noteOf(card({ unit: undefined, note: undefined, rowCount: 1240 }))).toBe('1.240 dòng')
})

const xLabels = (el: Element) => [...el.querySelectorAll('g[aria-label="x-axis tick label"] text')].map((t) => t.textContent).filter(Boolean)
async function drawn(c: PlotCardData) {
  const r = render(<PlotCard card={c} />)
  await waitFor(() => expect(r.container.querySelector('svg[data-chart]')).toBeTruthy())
  return r
}
const simple = (x: string, xs: Array<string | number>, kind: PlotCardData['plotKind'] = 'line', ys: Array<number | null> = xs.map((_, i) => i + 1)): PlotCardData =>
  card({ plotKind: kind, group: undefined, unit: undefined, note: undefined, x, y: ['v'], rows: xs.map((v, i) => ({ [x]: v, v: ys[i] ?? null })), rowCount: xs.length })

test('trục năm: nhãn 2021 2022 2023, không có dấu ngăn nghìn hay mốc lẻ', async () => {
  for (const xs of [[2021, 2022, 2023], ['2021', '2022', '2023']]) {
    const { container, unmount } = await drawn(simple('Kỳ', xs))
    expect(xLabels(container.querySelector('svg[data-chart]')!)).toEqual(['2021', '2022', '2023'])
    unmount()
  }
  // Cột tên năm dù số nhỏ (năm thứ 1, 2, 3) cũng là nhãn.
  const { container } = await drawn(simple('Năm', [1, 2, 3]))
  expect(xLabels(container.querySelector('svg[data-chart]')!)).toEqual(['1', '2', '3'])
})

test('trục số nguyên khác năm: chỉ nhãn số nguyên', async () => {
  const { container } = await drawn(simple('Lần', [1, 2, 3, 4]))
  const labels = xLabels(container.querySelector('svg[data-chart]')!)
  expect(labels.length).toBeGreaterThan(1)
  expect(labels.every((l) => /^\d+$/.test(l!))).toBe(true)
})

test('trục tháng: nhãn đúng các mốc có số liệu, không lặp; ngày giờ không múi giờ hiện như đã ghi', async () => {
  const { container, unmount } = await drawn(simple('Tháng', ['2026-07', '2026-08', '2026-09']))
  expect(xLabels(container.querySelector('svg[data-chart]')!)).toEqual(['T7/2026', 'T8/2026', 'T9/2026'])
  unmount()
  const r2 = await drawn(simple('Ngày', ['2026-09-01T00:00', '2026-09-02T00:00', '2026-09-03 00:00']))
  expect(xLabels(r2.container.querySelector('svg[data-chart]')!)).toEqual(['1/9', '2/9', '3/9'])
  r2.unmount()
  expect(modelOf(simple('Ngày', ['2026-09-01T00:00'])).xs[0]!.x).toEqual(new Date('2026-09-01T00:00:00Z'))
})

test('đường có ô trống: nét đứt ở chỗ trống', async () => {
  const { container } = await drawn(simple('Tuần', ['a', 'b', 'c', 'd', 'e'], 'line', [1, 2, null, 4, 5]))
  const d = container.querySelector('g[aria-label="line"] path')!.getAttribute('d')!
  expect(d.match(/M/g)!.length).toBe(2)
})

test('hơn sáu chuỗi: đủ chú giải, rê chuột không trùng khoá React', async () => {
  const names = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H']
  const rows = names.flatMap((g) => ['x1', 'x2'].map((x) => ({ X: x, G: g, V: 5 })))
  const err = vi.spyOn(console, 'error').mockImplementation(() => {})
  const { container } = await drawn(card({ x: 'X', y: ['V'], group: 'G', rows, rowCount: rows.length }))
  expect(container.querySelectorAll('.plot-legend li')).toHaveLength(8)
  const box = container.querySelector('.plot-box') as HTMLElement
  vi.spyOn(box, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: 600, bottom: 240, width: 600, height: 240, x: 0, y: 0, toJSON: () => ({}) })
  const { fireEvent } = await import('@testing-library/react')
  fireEvent.pointerMove(box, { clientX: 100, clientY: 100 })
  expect(container.querySelectorAll('.plot-mark')).toHaveLength(8)
  expect(err.mock.calls.some((c) => String(c[0]).includes('same key'))).toBe(false)
})

test('bánh: không có giá trị dương thì báo; quá sáu lát gộp phần nhỏ vào Khác; rê lát thấy giá trị', async () => {
  const pie = (rows: Array<[string, number]>) => card({ plotKind: 'pie', group: undefined, x: 'N', y: ['V'], rows: rows.map(([n, v]) => ({ N: n, V: v })), rowCount: rows.length })
  const { container, unmount } = render(<PlotCard card={pie([['a', 0], ['b', -3]])} />)
  expect(screen.getByText('Không có giá trị dương để vẽ biểu đồ tròn. Bấm Xem bảng để xem số liệu.')).toBeTruthy()
  expect(container.querySelector('svg[data-chart]')).toBeNull()
  expect((screen.getByRole('button', { name: 'Tải PNG' }) as HTMLButtonElement).disabled).toBe(true)
  unmount()
  const many = pie([['a', 30], ['b', 2], ['c', 20], ['Khác', 1], ['d', 15], ['e', 10], ['f', 3], ['g', 5]])
  expect(slicesOf(many).map((s) => [s.label, s.v])).toEqual([['a', 30], ['c', 20], ['d', 15], ['e', 10], ['g', 5], ['Khác', 6]])
  const r = render(<PlotCard card={many} />)
  const paths = r.container.querySelectorAll('svg[data-chart] path')
  expect(paths).toHaveLength(6)
  expect(new Set([...paths].map((p) => p.getAttribute('fill'))).size).toBe(6)
  const { fireEvent } = await import('@testing-library/react')
  fireEvent.pointerEnter(paths[0]!)
  expect(r.container.querySelector('.plot-tip')!.textContent).toBe('a3035%')
})

test('CSV chống công thức: chữ mở đầu = + - @ tab có dấu \' phía trước, số âm giữ nguyên', () => {
  expect(csvCell('=HYPERLINK("http://x")')).toBe('"\'=HYPERLINK(""http://x"")"')
  expect(csvCell('+1')).toBe("'+1")
  expect(csvCell('-a')).toBe("'-a")
  expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)")
  expect(csvCell('\tx')).toBe("'\tx")
  expect(csvCell(-3)).toBe('-3')
  expect(csvCell('a=b')).toBe('a=b')
})
