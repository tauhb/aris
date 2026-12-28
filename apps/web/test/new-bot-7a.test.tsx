import { render, screen } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { useState } from 'react'
import { expect, test, vi } from 'vitest'
import { NewBot } from '../src/shell/NewBot.tsx'

const SPACES = [{ id: 's1', name: 'Cá nhân' }]

test('7A tạo bot: nút đóng là icon-btn có icon x, không còn ký tự ×', () => {
  render(<NewBot spaces={SPACES} defaultSpaceId="s1" onCreate={async () => {}} onClose={() => {}} />)
  const close = screen.getByRole('button', { name: 'Đóng' })
  expect(close.className).toContain('icon-btn')
  expect(close.querySelector('svg.i')).toBeTruthy()
  expect(close.textContent).toBe('')
})

test('Bot mới là hộp thoại khuôn .ng (như Nhóm mới), focus vào ô Tên bot, đủ ô và nút Tạo', () => {
  render(<NewBot spaces={SPACES} defaultSpaceId="s1" onCreate={async () => {}} onClose={() => {}} />)
  const dlg = screen.getByRole('dialog', { name: 'Bot mới' })
  expect(dlg.getAttribute('aria-modal')).toBe('true')
  expect(dlg.classList.contains('ng')).toBe(true)
  expect(dlg.parentElement?.classList.contains('ng-overlay')).toBe(true)
  expect(document.activeElement).toBe(screen.getByLabelText('Tên bot'))
  expect(screen.getByLabelText('Space')).toBeTruthy()
  expect(screen.getAllByRole('button', { pressed: true })).toHaveLength(1)
  expect((screen.getByRole('button', { name: 'Tạo' }) as HTMLButtonElement).disabled).toBe(true)
})

test('Bot mới: Esc đóng, Tab đi vòng trong hộp, đóng thì trả focus về nút đã mở', async () => {
  function Host() {
    const [open, setOpen] = useState(false)
    return <><button type="button" onClick={() => setOpen(true)}>Tạo mới</button>{open && <NewBot spaces={SPACES} defaultSpaceId="s1" onCreate={async () => {}} onClose={() => setOpen(false)} />}</>
  }
  render(<Host />)
  const opener = screen.getByRole('button', { name: 'Tạo mới' })
  await userEvent.click(opener)
  const dlg = screen.getByRole('dialog', { name: 'Bot mới' })
  await userEvent.tab({ shift: true })
  await userEvent.tab({ shift: true })
  expect(dlg.contains(document.activeElement)).toBe(true)
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).toBe(opener)
})

test('Bot mới: Enter trong ô tên thì tạo; đang tạo thì Esc không đóng', async () => {
  let done: () => void = () => {}
  const onCreate = vi.fn(() => new Promise<void>((r) => { done = r }))
  const onClose = vi.fn()
  render(<NewBot spaces={SPACES} defaultSpaceId="s1" onCreate={onCreate} onClose={onClose} />)
  await userEvent.type(screen.getByLabelText('Tên bot'), 'Tín{Enter}')
  expect(onCreate).toHaveBeenCalledWith({ spaceId: 's1', name: 'Tín', mascot: expect.any(String) })
  await userEvent.keyboard('{Escape}')
  expect(onClose).not.toHaveBeenCalled()
  done()
})

test('Bot mới mở trước khi danh sách bot về: linh vật gợi ý đổi theo, linh vật đã tự chọn thì giữ', async () => {
  const props = { spaces: SPACES, defaultSpaceId: 's1', onCreate: async () => {}, onClose: () => {} }
  const pressed = () => screen.getByRole('button', { pressed: true }).getAttribute('aria-label')
  const { rerender } = render(<NewBot {...props} />)
  const first = pressed()
  rerender(<NewBot {...props} usedMascots={['aris']} />)
  expect(pressed()).not.toBe(first)
  await userEvent.click(screen.getByRole('button', { name: first! }))
  rerender(<NewBot {...props} usedMascots={['aris', 'x']} />)
  expect(pressed()).toBe(first)
})
