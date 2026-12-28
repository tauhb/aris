import { render, screen } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import { BarBtn } from '../src/computer/Viewer.tsx'

test('GĐ 7 P1 dọn sót 7A (c): nút thanh máy tính có tên đọc bằng nhãn, nhãn nằm trong .pc-bar-l để ẩn ở < 768; giữ các thuộc tính nút', () => {
  const onClick = vi.fn()
  render(<><BarBtn icon="point" label="Chỉ tay" aria-pressed onClick={onClick} /><BarBtn icon="hand" label="Điều khiển" className="btn-primary" disabled /></>)
  const point = screen.getByRole('button', { name: 'Chỉ tay' })
  expect(point.className).toBe('ghost')
  expect(point.getAttribute('aria-pressed')).toBe('true')
  expect(point.querySelector('svg.i')).toBeTruthy()
  expect(point.querySelector('.pc-bar-l')!.textContent).toBe('Chỉ tay')
  point.click(); expect(onClick).toHaveBeenCalled()
  const take = screen.getByRole('button', { name: 'Điều khiển' })
  expect(take.className).toBe('btn-primary')
  expect(take).toHaveProperty('disabled', true)
})
