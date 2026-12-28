// NC25b Task 9: canvas theo chủ đề kể cả khi chủ đề đổi giữa lúc vẽ lần đầu và lúc gắn bộ nghe (ảnh e2e lần chạy: trang sáng, canvas tối).
import { act, cleanup, render, screen } from '@testing-library/react'
import { useLayoutEffect } from 'react'
import { afterEach, expect, test } from 'vitest'
import { useColorMode } from '../src/workflows/color-mode.ts'

afterEach(() => { cleanup(); document.documentElement.dataset.theme = 'dark' })

function Show() { return <p data-testid="m">{useColorMode()}</p> }
/** Đổi chủ đề trong layout effect: chạy sau khi Show vẽ, trước effect thường của Show. */
function Flip({ to }: { to: 'light' | 'dark' }) { useLayoutEffect(() => { document.documentElement.dataset.theme = to }, [to]); return null }

test('chủ đề đổi trước khi bộ nghe gắn: vẫn nhận chủ đề mới', async () => {
  document.documentElement.dataset.theme = 'dark'
  render(<><Show /><Flip to="light" /></>)
  await act(async () => {})
  expect(screen.getByTestId('m').textContent).toBe('light')
})

test('đổi chủ đề sau khi gắn: theo ngay', async () => {
  document.documentElement.dataset.theme = 'light'
  render(<Show />)
  expect(screen.getByTestId('m').textContent).toBe('light')
  await act(async () => { document.documentElement.dataset.theme = 'dark' })
  expect(screen.getByTestId('m').textContent).toBe('dark')
})
