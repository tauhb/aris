import { act, render, screen } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { type ComponentProps, useState } from 'react'
import { expect, test } from 'vitest'
import { fold, matches } from '../src/lib/fold.ts'
import { closePalette, usePaletteOpen } from '../src/lib/palette.ts'
import { Sidebar } from '../src/shell/Sidebar.tsx'

const bot = (id: string, name: string) => ({ id, spaceId: 's1', name, mascot: 'tron' as const, description: '', instructions: '', modelProvider: 'c', modelId: 'm', thinking: null, engine: 'dsh' as const, agent: null, agentComputerId: null, agentModel: null, needsReview: null, pinned: false, unread: 0, notify: 'all' as const, waiting: null, lastRun: null, last: null, fleetEnabled: false, sectionId: null, parent: null, linked: false, costReport: 'near_limit' as const, approvalMode: 'ask' as const, modelUsable: true, canManage: true })
const g = { id: 'g1', threadId: 't', spaceId: 's1', name: 'Chốt sổ tháng 10', mainBotId: 'b1', people: [], helperReady: true, unread: 0, running: [], canManage: true, last: null,
  members: [{ botId: 'b1', name: 'Tín', mascot: 'tron', usable: true, autoReply: true }, { botId: 'b2', name: 'Hà', mascot: 'vuong', usable: true, autoReply: true }] }
function Harness(p: Partial<ComponentProps<typeof Sidebar>>) {
  const [q, setQ] = useState('')
  return <Sidebar spaces={[{ id: 's1', name: 'Kế toán' }]} bots={[bot('b1', 'Tín'), bot('b2', 'Hà'), bot('b3', 'Aris')]} groups={[g]} activeId={null} runningBotId={null}
    me={{ id: 'u1', name: 'Minh Anh' }} onCreate={() => {}} query={q} onQuery={setQ} {...p} />
}
const names = () => [...document.querySelectorAll('.roster .group-row .name, .roster .bot-row .name')].map((e) => e.textContent)

test('7A fold: bỏ dấu tiếng Việt cả đ, chữ thường; matches rỗng thì luôn khớp', () => {
  expect(fold('Chốt  Sổ Đơn')).toBe('chot so don')
  expect(matches('Tín', 'tin')).toBe(true)
  expect(matches('Hà', '')).toBe(true)
  expect(matches('Hà', 'x')).toBe(false)
})

test('7A ô tìm lọc tại chỗ theo tên không dấu; không khớp thì có câu và nút Xoá tìm kiếm', async () => {
  render(<Harness />)
  const box = screen.getByRole('searchbox', { name: 'Tìm bot, nhóm…' }) as HTMLInputElement
  await userEvent.type(box, 'tin')
  expect(names()).toEqual(['Tín'])
  await userEvent.clear(box); await userEvent.type(box, 'chot')
  expect(names()).toEqual(['Chốt sổ tháng 10'])
  await userEvent.clear(box); await userEvent.type(box, 'xyz')
  expect(screen.getByText('Không có bot hay nhóm nào khớp')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Xoá tìm kiếm' }))
  expect(box.value).toBe('')
  expect(names()).toEqual(['Chốt sổ tháng 10', 'Tín', 'Hà', 'Aris'])
})

test('GĐ 7 P2 gợi ý ⌘K trong ô tìm là nút Tìm nhanh mở bảng (phím tắt ở Shell); gõ chữ thì ẩn gợi ý; Esc xoá chữ', async () => {
  render(<Harness />)
  const box = screen.getByRole('searchbox', { name: 'Tìm bot, nhóm…' }) as HTMLInputElement
  const opened: boolean[] = []
  const unsub = (() => { const H = () => { opened.push(usePaletteOpen()); return null }; return render(<H />) })()
  await userEvent.click(screen.getByRole('button', { name: 'Tìm nhanh' }))
  expect(opened.at(-1)).toBe(true)
  act(() => closePalette()); unsub.unmount()
  await userEvent.type(box, 'ha')
  expect(screen.queryByRole('button', { name: 'Tìm nhanh' })).toBeNull()
  await userEvent.type(box, '{Escape}')
  expect(box.value).toBe('')
})

test('7A chân cột: chip space mở Cài đặt › Space, nút Thêm space mở Space mới', async () => {
  const opened: string[] = []
  render(<Harness spaceName="Space An Phát" onSpaces={() => opened.push('spaces')} onCreateSpace={() => opened.push('new')} />)
  await userEvent.click(screen.getByRole('button', { name: 'Space An Phát' }))
  await userEvent.click(screen.getByRole('button', { name: 'Thêm space' }))
  expect(opened).toEqual(['spaces', 'new'])
})
