import { render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { Markdown } from '../src/chat/Markdown.tsx'

vi.mock('mermaid', () => ({ default: { initialize: vi.fn(), render: vi.fn(async () => ({ svg: '<svg data-testid="sodo"></svg>' })) } }))

test('chữ đậm, danh sách, bảng, code inline', () => {
  const { container } = render(<Markdown text={'**đậm** và `x = 1`\n\n- một\n- hai\n\n| A | B |\n|---|---|\n| 1 | 2 |'} />)
  expect(container.querySelector('strong')?.textContent).toBe('đậm')
  expect(container.querySelectorAll('li')).toHaveLength(2)
  expect(container.querySelector('table td')?.textContent).toBe('1')
  expect(container.querySelector('code.inline')?.textContent).toBe('x = 1')
})

test('khối code có tên ngôn ngữ và nút Sao chép', async () => {
  const writeText = vi.fn(async () => {})
  Object.assign(navigator, { clipboard: { writeText } })
  render(<Markdown text={'```ts\nconst a = 1\n```'} />)
  expect(screen.getByText('ts')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Sao chép' }))
  expect(writeText).toHaveBeenCalledWith('const a = 1')
  expect(screen.getByRole('button', { name: 'Đã chép' })).toBeTruthy()
})

test('mermaid vẽ thành sơ đồ', async () => {
  render(<Markdown text={'```mermaid\ngraph TD; A-->B\n```'} />)
  await waitFor(() => expect(screen.getByRole('img', { name: 'Sơ đồ' }).innerHTML).toContain('sodo'))
})

test('liên kết mở tab mới, không chạy HTML thô', () => {
  const { container } = render(<Markdown text={'[aris](https://aris.vn) <img src=x onerror="alert(1)">'} />)
  const a = container.querySelector('a')!
  expect(a.getAttribute('target')).toBe('_blank')
  expect(a.getAttribute('rel')).toBe('noopener noreferrer')
  expect(container.querySelector('img')).toBeNull()
})

test('plainOf bỏ ký hiệu markdown cho dòng xem trước', async () => {
  const { plainOf } = await import('../src/chat/text.ts')
  expect(plainOf('### Đơn trễ tuần 44\n\nCó **3 đơn** ở `dang_giao`:\n\n| Mã | Trễ |\n|---|---|\n| DH-1 | 3 ngày |\n\n- Đã nhắn GHN\n\n```ts\nconst a = 1\n```'))
    .toBe('Đơn trễ tuần 44 Có 3 đơn ở dang_giao: Mã Trễ DH-1 3 ngày Đã nhắn GHN')
})

test('nhãn khoá bị che hiện thành chip có ổ khoá, chữ quanh nó giữ nguyên', () => {
  const { container } = render(<Markdown text={'Thấy khoá [khoá bị che · 40 ký tự] trong `.env` và [khoá bị che · 73 ký tự].'} />)
  const chips = container.querySelectorAll('.md-masked')
  expect([...chips].map((c) => c.textContent)).toEqual(['khoá bị che · 40 ký tự', 'khoá bị che · 73 ký tự'])
  expect(chips[0]!.querySelector('svg')).toBeTruthy()
  expect(container.textContent).toBe('Thấy khoá khoá bị che · 40 ký tự trong .env và khoá bị che · 73 ký tự.')
  expect(container.querySelector('code.inline')?.textContent).toBe('.env')
})
