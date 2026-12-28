import { render, screen, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { expect, test } from 'vitest'
import type { BotListItem } from '@aris/contracts'
import type { z } from 'zod'
import { GroupSettings } from '../src/shell/GroupSettings.tsx'

type BotT = z.infer<typeof BotListItem>
const g = { id: 'g1', threadId: 't', spaceId: 's1', name: 'Kế toán', mainBotId: 'b1', people: [], helperReady: true, unread: 0, running: [], canManage: true, last: null,
  members: [{ botId: 'b1', name: 'Tín', mascot: 'tron', usable: true, autoReply: true }, { botId: 'b2', name: 'Hà', mascot: 'vuong', usable: true, autoReply: true }, { botId: 'b3', name: 'Mai', mascot: 'tron', usable: false, autoReply: true }] }

type H = { onRename: (n: string) => Promise<void>; onMain: (id: string) => Promise<void>; onAutoReply: (id: string, on: boolean) => Promise<void>; onAdd: (ids: string[]) => Promise<void>; onRemove: (id: string) => Promise<void>; onArchive: () => Promise<void>; onOpenBot: (id: string) => void; onClose: () => void }
/** Các hàm của cột ghi vào `calls`; `over` thay hàm nào cần (theo tên ngắn). */
function handlers(over: Partial<Record<'rename' | 'main' | 'add' | 'remove' | 'archive' | 'autoReply', (...a: never[]) => Promise<void>>> = {}) {
  const calls: unknown[][] = []
  const rec = (k: 'rename' | 'main' | 'add' | 'remove' | 'archive' | 'autoReply') => async (...a: unknown[]) => { calls.push([k, ...a]); if (over[k]) await (over[k] as (...x: unknown[]) => Promise<void>)(...a) }
  const h: H & { calls: unknown[][] } = {
    calls, onRename: rec('rename'), onMain: rec('main'), onAutoReply: rec('autoReply'), onAdd: rec('add'), onRemove: rec('remove'), onArchive: rec('archive'),
    onOpenBot: (id) => { calls.push(['open', id]) }, onClose: () => { calls.push(['close']) },
  }
  return h
}
const bot = (id: string, name: string, extra: Partial<BotT> = {}) => ({ id, name, spaceId: 's1', mascot: 'tron', engine: 'dsh', ...extra }) as BotT

test('bot chính và bot không nhận việc có nhãn', () => {
  render(<GroupSettings group={g} spaceBots={[]} {...handlers()} />)
  expect(within(screen.getByRole('listitem', { name: /Tín/ })).getByText('Bot chính')).toBeTruthy()
  expect(within(screen.getByRole('listitem', { name: /Mai/ })).getByText('Không nhận việc')).toBeTruthy()
  expect(screen.getByText('3 bot')).toBeTruthy()
})

test('đổi bot chính và gỡ bot có hỏi lại', async () => {
  const h = handlers()
  render(<GroupSettings group={g} spaceBots={[]} {...h} />)
  await userEvent.click(screen.getByRole('button', { name: 'Tuỳ chọn Hà' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Đặt làm bot chính' }))
  expect(h.calls).toContainEqual(['main', 'b2'])
  await userEvent.click(screen.getByRole('button', { name: 'Tuỳ chọn Hà' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Gỡ khỏi nhóm' }))
  expect(screen.getByText('Gỡ Hà khỏi nhóm? Hà dừng việc đang làm trong nhóm.')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Gỡ' }))
  expect(h.calls).toContainEqual(['remove', 'b2'])
})

test('nhóm 2 bot không gỡ được', async () => {
  render(<GroupSettings group={{ ...g, members: g.members.slice(0, 2) }} spaceBots={[]} {...handlers()} />)
  await userEvent.click(screen.getByRole('button', { name: 'Tuỳ chọn Hà' }))
  expect(screen.getByRole('menuitem', { name: 'Gỡ khỏi nhóm' }).getAttribute('aria-disabled')).toBe('true')
  expect(screen.getByText('Nhóm cần ít nhất 2 bot')).toBeTruthy()
})

test('không phải người tạo thì không có Lưu trữ nhóm', () => {
  render(<GroupSettings group={{ ...g, canManage: false }} spaceBots={[]} {...handlers()} />)
  expect(screen.queryByRole('button', { name: 'Lưu trữ nhóm' })).toBeNull()
})

test('lỗi khi gỡ hiện tại chỗ', async () => {
  const h = handlers({ remove: () => Promise.reject(new Error('Cần là chủ bot hoặc quản trị space để đưa bot vào nhóm')) })
  render(<GroupSettings group={g} spaceBots={[]} {...h} />)
  await userEvent.click(screen.getByRole('button', { name: 'Tuỳ chọn Hà' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Gỡ khỏi nhóm' }))
  await userEvent.click(screen.getByRole('button', { name: 'Gỡ' }))
  expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Cần là chủ bot hoặc quản trị space để đưa bot vào nhóm')
  expect(within(screen.getByRole('listitem', { name: /Hà/ })).getByRole('alert')).toBeTruthy()
})

test('đổi tên: Enter lưu, Esc bỏ, rỗng không lưu', async () => {
  const h = handlers()
  render(<GroupSettings group={g} spaceBots={[]} {...h} />)
  const box = screen.getByRole('textbox', { name: 'Tên nhóm' }) as HTMLInputElement
  await userEvent.clear(box)
  await userEvent.type(box, 'Chốt sổ{Enter}')
  expect(h.calls.filter(([k]) => k === 'rename')).toEqual([['rename', 'Chốt sổ']])
  await userEvent.clear(box)
  await userEvent.type(box, 'Khác{Escape}')
  expect(box.value).toBe('Kế toán')
  await userEvent.clear(box)
  await userEvent.tab()
  expect(h.calls.filter(([k]) => k === 'rename')).toHaveLength(1)
  expect(box.value).toBe('Kế toán')
})

test('Thêm bot: chỉ bot cùng space, chưa ở nhóm, không phải CLI; đủ 10 bot thì nút mờ', async () => {
  const h = handlers()
  const spaceBots = [bot('b1', 'Tín'), bot('b4', 'Lan'), bot('b5', 'Cường', { engine: 'agent' }), bot('b6', 'Ngoài', { spaceId: 's2' }), bot('b7', 'Bảo')]
  const { unmount } = render(<GroupSettings group={g} spaceBots={spaceBots} {...h} />)
  await userEvent.click(screen.getByRole('button', { name: 'Thêm bot' }))
  expect(screen.getAllByRole('checkbox').map((c) => c.getAttribute('aria-label'))).toEqual(['Lan', 'Bảo'])
  await userEvent.click(screen.getByRole('checkbox', { name: 'Bảo' }))
  await userEvent.click(screen.getByRole('button', { name: 'Thêm' }))
  expect(h.calls).toContainEqual(['add', ['b7']])
  unmount()
  const ten = Array.from({ length: 10 }, (_, i) => ({ botId: `x${i}`, name: `Bot ${i}`, mascot: 'tron', usable: true, autoReply: true }))
  render(<GroupSettings group={{ ...g, members: ten }} spaceBots={spaceBots} {...handlers()} />)
  expect((screen.getByRole('button', { name: 'Thêm bot' }) as HTMLButtonElement).disabled).toBe(true)
})

test('Lưu trữ nhóm hỏi lại rồi mới lưu trữ; bấm tên bot mở chat riêng; Đóng', async () => {
  const h = handlers()
  render(<GroupSettings group={g} spaceBots={[]} {...h} />)
  await userEvent.click(screen.getByRole('button', { name: 'Lưu trữ nhóm' }))
  expect(screen.getByText('Lưu trữ nhóm Kế toán? Mọi bot dừng việc trong nhóm. Tin nhắn vẫn được giữ.')).toBeTruthy()
  expect(h.calls.some(([k]) => k === 'archive')).toBe(false)
  await userEvent.click(screen.getByRole('button', { name: 'Lưu trữ' }))
  expect(h.calls).toContainEqual(['archive'])
  await userEvent.click(screen.getByRole('button', { name: 'Hà' }))
  expect(h.calls).toContainEqual(['open', 'b2'])
  await userEvent.click(screen.getByRole('button', { name: 'Đóng' }))
  expect(h.calls).toContainEqual(['close'])
})

test('menu thành viên: mũi tên đổi mục, Esc và Gỡ trả/đưa tiêu điểm đúng nút', async () => {
  render(<GroupSettings group={g} spaceBots={[]} {...handlers()} />)
  const trigger = screen.getByRole('button', { name: 'Tuỳ chọn Hà' })
  await userEvent.click(trigger)
  expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Đặt làm bot chính' }))
  await userEvent.keyboard('{ArrowDown}')
  expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Gỡ khỏi nhóm' }))
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('menu')).toBeNull()
  expect(document.activeElement).toBe(trigger)
  await userEvent.click(trigger)
  await userEvent.click(screen.getByRole('menuitem', { name: 'Gỡ khỏi nhóm' }))
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Gỡ' }))
})

test('công tắc Tự trả lời gọi đúng bot; chưa có Model phụ thì báo', async () => {
  const h = handlers()
  const { rerender } = render(<GroupSettings group={g} spaceBots={[]} {...h} />)
  expect(screen.getByText('Tự trả lời')).toBeTruthy()
  await userEvent.click(screen.getByRole('switch', { name: 'Hà tự trả lời' }))
  expect(h.calls).toContainEqual(['autoReply', 'b2', false])
  expect(screen.queryByText(/Chưa có Model phụ/)).toBeNull()
  rerender(<GroupSettings group={{ ...g, helperReady: false }} spaceBots={[]} {...h} />)
  expect(screen.getByText(/Chưa có Model phụ/)).toBeTruthy()
})

test('không có quyền đổi Tự trả lời: công tắc giữ trạng thái, lỗi hiện ở dòng của bot', async () => {
  const h = handlers({ autoReply: () => Promise.reject(new Error('Cần là chủ bot hoặc quản trị space để đổi Tự trả lời')) })
  render(<GroupSettings group={g} spaceBots={[]} {...h} />)
  await userEvent.click(screen.getByRole('switch', { name: 'Hà tự trả lời' }))
  const row = within(screen.getByRole('listitem', { name: /Hà/ }))
  expect((await row.findByRole('alert')).textContent).toBe('Cần là chủ bot hoặc quản trị space để đổi Tự trả lời')
  expect(row.getByRole('switch').getAttribute('aria-checked')).toBe('true')
})
