import { render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { afterEach, expect, test, vi } from 'vitest'
import { emptyThread } from '../src/chat/reducer.ts'
import { RpcContext } from '../src/lib/rpc.ts'
import { Composer } from '../src/shell/Composer.tsx'
import { GroupComposer, slashBot } from '../src/shell/GroupComposer.tsx'
import { slashAt, skillTokens } from '../src/shell/SkillPicker.tsx'
import { Transcript } from '../src/shell/Transcript.tsx'
import { fakeRpc } from './fake-rpc.ts'

const SKILLS = [
  { name: 'bao-cao-cong-no', description: 'Lập báo cáo công nợ theo nhà cung cấp từ sổ chi tiết', source: 'bot' as const },
  { name: 'doi-soat-hoa-don', description: 'Đối soát hoá đơn đầu vào với sổ kế toán', source: 'taught' as const },
  { name: 'viet-email-khach', description: 'Soạn email trả lời khách', source: 'manual' as const },
  { name: 'tom-tat-hop-dong', description: 'Tóm tắt hợp đồng mua bán', source: 'github' as const },
  { name: 'office-xlsx', description: 'Soạn, sửa bảng tính Excel', source: 'builtin' as const },
]

function withRpc(botSkills: Record<string, typeof SKILLS>, ui: ReactNode) {
  const f = fakeRpc({ botSkills })
  render(<RpcContext.Provider value={f.rpc}>{ui}</RpcContext.Provider>)
  return f
}
afterEach(() => { localStorage.clear(); history.replaceState(null, '', '/') })

test('slashAt chỉ nhận / ở đầu từ; skillTokens theo khuôn dsh', () => {
  expect(slashAt('/', 1)).toEqual({ at: 0, q: '' })
  expect(slashAt('chị /doi', 8)).toEqual({ at: 4, q: 'doi' })
  expect(slashAt('a/b', 3)).toBeNull()
  expect(slashAt('https://x', 8)).toBeNull()
  expect(skillTokens('/doi-soat-hoa-don tháng 10, xem /x. và /bao-cao')).toEqual(['doi-soat-hoa-don', 'bao-cao'])
})

test('gõ / mở bảng "Skill Tín dùng được": nguồn bên phải, dòng đầu đang chọn; lọc theo chữ gõ', async () => {
  const f = withRpc({ bt1: SKILLS }, <Composer botId="bt1" botName="Tín" running={false} onSend={async () => {}} onStop={() => {}} />)
  const box = screen.getByLabelText('Tin nhắn')
  await userEvent.type(box, '/')
  const list = await screen.findByRole('listbox', { name: 'Skill Tín dùng được' })
  expect(f.calls).toContainEqual(['skills.forBot', { botId: 'bt1' }])
  expect(screen.getByText('↑↓ chọn · Enter dùng · Esc đóng')).toBeTruthy()
  const opts = within(list).getAllByRole('option')
  expect(opts.map((o) => o.querySelector('.skp-name')?.textContent)).toEqual(SKILLS.map((k) => `/${k.name}`))
  expect(opts.map((o) => o.querySelector('.skp-src')?.textContent)).toEqual(['Bot tạo', 'Dạy', 'Viết tay', 'GitHub', 'Có sẵn'])
  expect(opts[0]!.getAttribute('aria-selected')).toBe('true')
  expect(box.getAttribute('aria-activedescendant')).toBe(opts[0]!.id)
  await userEvent.type(box, 'hop')
  expect(within(screen.getByRole('listbox')).getAllByRole('option').map((o) => o.querySelector('.skp-name')?.textContent)).toEqual(['/tom-tat-hop-dong'])
  await userEvent.type(box, 'zzz')
  expect(screen.queryByRole('listbox')).toBeNull()
})

test('↓ Enter chèn /tên và hiện chip; Enter tiếp theo gửi chữ giữ nguyên /tên', async () => {
  const onSend = vi.fn(async () => {})
  withRpc({ bt2: SKILLS }, <Composer botId="bt2" botName="Tín" running={false} onSend={onSend} onStop={() => {}} />)
  const box = screen.getByLabelText('Tin nhắn') as HTMLTextAreaElement
  await userEvent.type(box, '/')
  await screen.findByRole('listbox')
  await userEvent.keyboard('{ArrowDown}{Enter}')
  expect(box.value).toBe('/doi-soat-hoa-don ')
  expect(onSend).not.toHaveBeenCalled()
  expect(screen.queryByRole('listbox')).toBeNull()
  expect(await screen.findByLabelText('Bỏ skill doi-soat-hoa-don')).toBeTruthy()
  await userEvent.type(box, 'tháng 10 giúp chị{Enter}')
  expect(onSend).toHaveBeenCalledWith('/doi-soat-hoa-don tháng 10 giúp chị', [])
})

test('bấm chuột chọn; Esc đóng bảng mà không gửi, không dừng; / giữa từ không mở', async () => {
  const onSend = vi.fn(async () => {})
  const onStop = vi.fn()
  withRpc({ bt3: SKILLS }, <Composer botId="bt3" botName="Tín" running stoppable onSend={onSend} onStop={onStop} />)
  const box = screen.getByLabelText('Tin nhắn') as HTMLTextAreaElement
  await userEvent.type(box, 'xem /')
  await screen.findByRole('listbox')
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('listbox')).toBeNull()
  expect(onStop).not.toHaveBeenCalled()
  await userEvent.clear(box)
  await userEvent.type(box, 'a/')
  await new Promise((r) => setTimeout(r, 20))
  expect(screen.queryByRole('listbox')).toBeNull()
  await userEvent.type(box, ' /bao')
  const opt = await screen.findByRole('option', { name: /bao-cao-cong-no/ })
  await userEvent.pointer({ keys: '[MouseLeft>]', target: opt })
  expect(box.value).toBe('a/ /bao-cao-cong-no ')
  // Bỏ chip thì bỏ /tên khỏi chữ.
  await userEvent.click(await screen.findByLabelText('Bỏ skill bao-cao-cong-no'))
  expect(box.value).toBe('a/ ')
})

test('không có RpcContext (ô nhắn dựng riêng): / không mở gì, Enter vẫn gửi', async () => {
  const onSend = vi.fn(async () => {})
  render(<Composer botId="bt4" botName="Tín" running={false} onSend={onSend} onStop={() => {}} />)
  await userEvent.type(screen.getByLabelText('Tin nhắn'), '/x{Enter}')
  expect(onSend).toHaveBeenCalledWith('/x', [])
})

const GM = [
  { botId: 'g-tin', name: 'Tín', mascot: 'tin', usable: true },
  { botId: 'g-ha', name: 'Hà', mascot: 'ha', usable: true },
  { botId: 'g-mai', name: 'Mai', mascot: 'mai', usable: false },
]

test('slashBot: bot @ sau cùng, không có thì bot trả lời mặc định, bot không nhận việc thì không', () => {
  expect(slashBot('@Tín xem rồi @Hà làm /', GM, 'g-tin')?.botId).toBe('g-ha')
  expect(slashBot('làm /', GM, 'g-tin')?.botId).toBe('g-tin')
  expect(slashBot('làm /', GM, null)).toBeNull()
  expect(slashBot('@Mai làm /', GM, 'g-tin')).toBeNull()
})

test('nhóm chat: bảng chọn theo bot được @, không xác định được bot thì không mở', async () => {
  const f = withRpc({ 'g-ha': SKILLS.slice(0, 2), 'g-tin': SKILLS }, <GroupComposer groupId="gx" members={GM} mainBotId={null} running={{}} onSend={async () => {}} onStopBot={() => {}} onStopAll={() => {}} />)
  const box = screen.getByRole('combobox') as HTMLTextAreaElement
  await userEvent.type(box, 'chị /')
  await new Promise((r) => setTimeout(r, 20))
  expect(screen.queryByRole('listbox', { name: /Skill/ })).toBeNull()
  expect(f.calls.some(([k]) => k === 'skills.forBot')).toBe(false)
  await userEvent.clear(box)
  // Gõ thẳng (không chọn từ bảng @): chữ sau @Hà là một từ đầy đủ.
  await userEvent.type(box, '@Hà {Escape}/')
  const list = await screen.findByRole('listbox', { name: 'Skill Hà dùng được' })
  expect(within(list).getAllByRole('option')).toHaveLength(2)
  await userEvent.keyboard('{Enter}')
  expect(box.value).toBe('@Hà /bao-cao-cong-no ')
})

test('tin đã gửi: /tên khớp skill hiện chip đứng đầu, bấm mở trang Skills của tôi ở skill đó', async () => {
  const msg = { id: 'm1', seq: 1, role: 'user' as const, runId: 'r1', blocks: [{ type: 'text' as const, text: '/doi-soat-hoa-don tháng 10 giúp chị, /khong-co thì thôi' }], createdAt: new Date(0), replyToId: null, reactions: [], via: null, rating: null, authorId: null }
  const { container } = render(<Transcript botName="Tín" botMascot="tin" state={{ ...emptyThread, loaded: true, messages: [msg] }} skills={SKILLS} />)
  const bubble = container.querySelector('.msg.user')!
  const chip = within(bubble as HTMLElement).getByRole('button', { name: '/doi-soat-hoa-don' })
  expect(bubble.firstElementChild).toBe(chip)
  expect(bubble.textContent).toBe('/doi-soat-hoa-don tháng 10 giúp chị, /khong-co thì thôi')
  expect(within(bubble as HTMLElement).queryByRole('button', { name: '/khong-co' })).toBeNull()
  await userEvent.click(chip)
  await waitFor(() => expect(`${location.pathname}${location.search}`).toBe('/app/skills/mine?skill=doi-soat-hoa-don'))
})
