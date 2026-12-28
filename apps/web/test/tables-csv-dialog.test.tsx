import { screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Column, TableDetail } from '@aris/contracts/tables'
import { CsvImportDialog } from '../src/tables/CsvImportDialog.tsx'
import { downloadCsv } from '../src/tables/csvDownload.ts'
import { fakeRpc } from './fake-rpc.ts'
import { mountWith } from './render-rpc.tsx'

const PREVIEW = {
  encoding: 'UTF-8', delimiter: ';', header: ['Tên', 'Doanh số', 'Ghi chú'], rowCount: 3912,
  sample: [['An', '100', 'x'], ['Bình', '200', 'y']],
  guesses: [{ name: 'Tên', type: 'text' }, { name: 'Doanh số', type: 'number' }, { name: 'Ghi chú', type: 'text' }],
}
const COLS: Column[] = [{ id: 'c1', name: 'tên', type: 'text' }, { id: 'c2', name: 'Doanh số', type: 'number' }]
const table = { id: 't1', spaceId: 's1', name: 'Khách', columns: COLS, views: [], schemaRev: 1 } as unknown as TableDetail

function setup(target: Parameters<typeof CsvImportDialog>[0]['target'], result: unknown = { ok: true, tableId: 'tn', rows: 3912 }) {
  const f = fakeRpc()
  const calls: Array<[string, unknown]> = []
  f.rpc.tables = { csv: {
    preview: async (i: unknown) => { calls.push(['preview', i]); return PREVIEW },
    import: async (i: unknown) => { calls.push(['import', i]); return result },
  } } as never
  const onDone = vi.fn(); const onClose = vi.fn()
  mountWith(f, <CsvImportDialog target={target} onDone={onDone} onClose={onClose} />)
  return { calls, onDone, onClose }
}
const file = (name = 'khach-hang.csv') => new File(['Tên;Doanh số;Ghi chú\nAn;100;x'], name, { type: 'text/csv' })
const pickFile = async (f = file()) => { await userEvent.upload(screen.getByLabelText('Chọn tệp CSV') as HTMLInputElement, f) }

test('chọn tệp gọi preview, hiện kiểu đoán và tên bảng mặc định', async () => {
  const { calls } = setup({ kind: 'new', spaceId: 's1' })
  await pickFile()
  expect(await screen.findByText(/khach-hang\.csv · 3\.912 dòng · phân cách ";" · UTF-8/)).toBeTruthy()
  expect(calls[0][0]).toBe('preview')
  expect(typeof (calls[0][1] as { fileBase64: string }).fileBase64).toBe('string')
  expect((screen.getByLabelText('Tên bảng') as HTMLInputElement).value).toBe('khach-hang')
  const num = screen.getByLabelText('Kiểu của Doanh số') as HTMLSelectElement
  expect(num.value).toBe('number')
  expect(within(num).getByRole('option', { name: 'Số (đoán)' })).toBeTruthy()
  expect(screen.getByText(/Nhập không kích hoạt routine/)).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Tạo bảng 3.912 dòng' })).toBeTruthy()
})

test('đổi một cột sang Bỏ qua rồi nhập gửi mapping đúng', async () => {
  const { calls, onDone } = setup({ kind: 'new', spaceId: 's1' })
  await pickFile()
  await screen.findByText(/3\.912 dòng ·/)
  await userEvent.selectOptions(screen.getByLabelText('Kiểu của Ghi chú'), 'skip')
  await userEvent.click(screen.getByRole('button', { name: 'Tạo bảng 3.912 dòng' }))
  await waitFor(() => expect(onDone).toHaveBeenCalledWith('tn'))
  const imp = calls.find(([k]) => k === 'import')![1] as { fileName: string; target: unknown; mapping: unknown }
  expect(imp.fileName).toBe('khach-hang.csv')
  expect(imp.target).toEqual({ kind: 'new', spaceId: 's1', name: 'khach-hang' })
  expect(imp.mapping).toEqual([{ source: 0, type: 'text' }, { source: 1, type: 'number' }, { source: 2, skip: true }])
})

test('kết quả lỗi hiện khối lỗi và danh sách, không gọi onDone', async () => {
  const { onDone } = setup({ kind: 'new', spaceId: 's1' }, { ok: false, errors: [{ line: 214, column: 'Doanh số 2026', message: '"liên hệ" không phải số' }, { line: 9, column: 'Doanh số 2026', message: 'x' }, { line: 10, column: 'Doanh số 2026', message: 'y' }] })
  await pickFile()
  await screen.findByText(/3\.912 dòng ·/)
  await userEvent.click(screen.getByRole('button', { name: 'Tạo bảng 3.912 dòng' }))
  expect(await screen.findByText('Chưa nhập dòng nào: 3 dòng lỗi')).toBeTruthy()
  expect(screen.getByText('Dòng 214, "Doanh số 2026": "liên hệ" không phải số')).toBeTruthy()
  expect(screen.getByText('Đổi cột sang Chữ hoặc sửa tệp rồi nhập lại.')).toBeTruthy()
  expect(onDone).not.toHaveBeenCalled()
})

test('bảng có sẵn: tự khớp cột theo tên không phân biệt hoa thường, cột lạ là Bỏ qua', async () => {
  const { calls, onDone } = setup({ kind: 'existing', table })
  await pickFile()
  await screen.findByText(/3\.912 dòng ·/)
  expect((screen.getByLabelText('Cột đích của Tên') as HTMLSelectElement).value).toBe('c1')
  expect((screen.getByLabelText('Cột đích của Doanh số') as HTMLSelectElement).value).toBe('c2')
  expect((screen.getByLabelText('Cột đích của Ghi chú') as HTMLSelectElement).value).toBe('')
  await userEvent.click(screen.getByRole('button', { name: 'Nhập 3.912 dòng' }))
  await waitFor(() => expect(onDone).toHaveBeenCalledWith('tn'))
  const imp = calls.find(([k]) => k === 'import')![1] as { target: unknown; mapping: unknown }
  expect(imp.target).toEqual({ kind: 'existing', tableId: 't1' })
  expect(imp.mapping).toEqual([{ source: 0, columnId: 'c1' }, { source: 1, columnId: 'c2' }, { source: 2, skip: true }])
})

test('đếm dòng lỗi theo số dòng khác nhau', async () => {
  setup({ kind: 'new', spaceId: 's1' }, { ok: false, errors: [{ line: 5, column: 'A', message: 'sai' }, { line: 5, column: 'B', message: 'sai' }, { line: 6, column: 'A', message: 'sai' }] })
  await pickFile()
  await screen.findByText(/3\.912 dòng ·/)
  await userEvent.click(screen.getByRole('button', { name: 'Tạo bảng 3.912 dòng' }))
  expect(await screen.findByText('Chưa nhập dòng nào: 2 dòng lỗi')).toBeTruthy()
})

test('đủ 20 mục lỗi: ghi ít nhất', async () => {
  const errs = Array.from({ length: 20 }, (_, i) => ({ line: i + 2, column: 'C', message: 'sai' }))
  setup({ kind: 'new', spaceId: 's1' }, { ok: false, errors: errs })
  await pickFile()
  await screen.findByText(/3\.912 dòng ·/)
  await userEvent.click(screen.getByRole('button', { name: 'Tạo bảng 3.912 dòng' }))
  expect(await screen.findByText('Chưa nhập dòng nào: ít nhất 20 dòng lỗi')).toBeTruthy()
})

test('bảng có sẵn: không có cột tệp trong danh sách đích và một cột đích chỉ khớp một nguồn', async () => {
  const t = { ...table, columns: [...COLS, { id: 'cf', name: 'Ghi chú', type: 'file' }] } as unknown as TableDetail
  const f = fakeRpc()
  f.rpc.tables = { csv: { preview: async () => ({ ...PREVIEW, header: ['Tên', 'TÊN', 'Ghi chú'], guesses: PREVIEW.guesses }), import: async () => ({ ok: true, tableId: 't1', rows: 1 }) } } as never
  mountWith(f, <CsvImportDialog target={{ kind: 'existing', table: t }} onDone={vi.fn()} onClose={vi.fn()} />)
  await pickFile()
  await screen.findByText(/3\.912 dòng ·/)
  const sel = screen.getByLabelText('Cột đích của Tên') as HTMLSelectElement
  expect(within(sel).queryByRole('option', { name: 'Ghi chú' })).toBeNull()
  expect(sel.value).toBe('c1')
  expect((screen.getByLabelText('Cột đích của TÊN') as HTMLSelectElement).value).toBe('')
  expect((screen.getByLabelText('Cột đích của Ghi chú') as HTMLSelectElement).value).toBe('')
})

test('tệp quá 5 MB bị chặn trước khi gọi preview', async () => {
  const { calls } = setup({ kind: 'new', spaceId: 's1' })
  const big = new File(['x'], 'to.csv', { type: 'text/csv' })
  Object.defineProperty(big, 'size', { value: 5 * 1024 * 1024 + 1 })
  await pickFile(big)
  expect(await screen.findByText('Tệp lớn quá, tối đa 5 MB.')).toBeTruthy()
  expect(calls).toHaveLength(0)
})

let createUrl: ReturnType<typeof vi.fn>
beforeEach(() => { createUrl = vi.fn(() => 'blob:x'); (URL as unknown as { createObjectURL: unknown }).createObjectURL = createUrl; (URL as unknown as { revokeObjectURL: unknown }).revokeObjectURL = vi.fn() })
afterEach(() => { vi.restoreAllMocks() })

test('downloadCsv tạo Blob text/csv và bấm a[download]', () => {
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  downloadCsv('don-hang.csv', 'a,b\n1,2')
  const blob = createUrl.mock.calls[0][0] as Blob
  expect(blob.type).toBe('text/csv;charset=utf-8')
  expect(click).toHaveBeenCalledTimes(1)
  expect(click.mock.contexts[0]).toHaveProperty('download', 'don-hang.csv')
})
