import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { Sidebar } from '../src/shell/Sidebar.tsx'

const bot = (id: string, name: string, extra = {}) => ({ id, spaceId: 's1', name, mascot: 'tron' as const, description: '', instructions: '', modelProvider: 'c', modelId: 'm', thinking: null, engine: 'dsh' as const, agent: null, agentComputerId: null, agentModel: null, needsReview: null, pinned: false, unread: 0, notify: 'all' as const, waiting: null, lastRun: null, last: null, fleetEnabled: false, sectionId: null, parent: null, linked: false, costReport: 'near_limit' as const, approvalMode: 'ask' as const, modelUsable: true, canManage: true, ...extra })

test('mục Đã ghim ở trên; tin cuối, giờ, số chưa đọc; bấm ghim gọi onPin', async () => {
  const pins: Array<[string, boolean]> = []
  render(<Sidebar spaces={[{ id: 's1', name: 'Chăm sóc khách hàng' }]} activeId={null} runningBotId={null} me={{ name: 'Minh Anh' }}
    onCreate={() => {}} query="" onQuery={() => {}} onPin={(id, p) => pins.push([id, p])}
    bots={[bot('b1', 'Lan', { pinned: true, unread: 2, last: { text: 'Khách đã trả lời ạ.', role: 'bot', at: new Date() } }), bot('b2', 'Lâm')]} />)
  const heads = [...document.querySelectorAll('.space-head')].map((e) => e.textContent)
  expect(heads).toEqual(['Đã ghim'])
  expect(screen.getByText('Khách đã trả lời ạ.')).toBeTruthy()
  expect(document.querySelector('.unread')?.textContent).toBe('2 tin chưa đọc')
  await userEvent.click(screen.getByRole('button', { name: 'Ghim Lâm' }))
  expect(pins).toEqual([['b2', true]])
})

const SECTIONS = [{ id: 's-b', spaceId: 's1', name: 'Công nợ' }, { id: 's-a', spaceId: 's1', name: 'Báo cáo' }]
const base = { spaces: [{ id: 's1', name: 'Kế toán' }], activeId: null, runningBotId: null, me: { id: 'u1', name: 'Minh Anh' }, onCreate: () => {}, query: '', onQuery: () => {} }
const sectionBots = () => [bot('tin', 'Tín', { sectionId: 's-b' }), bot('ha', 'Hà', { sectionId: 's-b' }), bot('mai', 'Mai', { sectionId: 's-a' }), bot('aris', 'Aris')]
const navText = () => [...document.querySelectorAll('nav .sect > span:first-child, nav .bot-row .name')].map((e) => e.textContent)

afterEach(() => { vi.useRealTimers() })

test('bot chưa có tin: nhãn đi theo việc chuỗi còn model dùng được hay không', () => {
  render(<Sidebar {...base} bots={[
    bot('a', 'Còn', { modelUsable: true }),
    bot('b', 'Tắt', { modelUsable: false }),
    bot('c', 'Trống', { modelProvider: null, modelId: null, modelUsable: false }),
  ]} />)
  const previewOf = (name: string) => screen.getByRole('link', { name: new RegExp(`^${name}`) }).querySelector('.preview')?.textContent
  expect(previewOf('Còn')).toBe('Sẵn sàng')
  expect(previewOf('Tắt')).toBe('Model không khả dụng')
  expect(previewOf('Trống')).toBe('Chưa chọn model')
})

test('bot xếp theo section a-b-c, bot chưa xếp nằm dưới nhãn Chưa xếp', () => {
  render(<Sidebar {...base} bots={sectionBots()} sections={SECTIONS} />)
  expect(navText()).toEqual(['Báo cáo', 'Mai', 'Công nợ', 'Tín', 'Hà', 'Chưa xếp', 'Aris'])
})

test('space chưa có section thì không có nhãn Chưa xếp', () => {
  render(<Sidebar {...base} bots={[bot('aris', 'Aris'), bot('mai', 'Mai')]} />)
  expect(screen.queryByText('Chưa xếp')).toBeNull()
})

test('section trống bị ẩn', () => {
  render(<Sidebar {...base} bots={[bot('mai', 'Mai', { sectionId: 's-a' }), bot('aris', 'Aris')]} sections={SECTIONS} />)
  expect(screen.queryByText('Công nợ')).toBeNull()
  expect(screen.getByText('Báo cáo')).toBeTruthy()
})

test('bot chờ người lên đầu nhóm section; bot đã ghim vẫn ở nhóm Đã ghim', () => {
  const bots = [bot('tin', 'Tín', { sectionId: 's-b' }), bot('ha', 'Hà', { sectionId: 's-b', waiting: { runId: 'r', messageId: 'm', kind: 'ask' } }), bot('mai', 'Mai', { sectionId: 's-b', pinned: true })]
  render(<Sidebar {...base} bots={bots} sections={SECTIONS} />)
  expect([...document.querySelectorAll('.space-head')].map((e) => e.textContent)).toEqual(['Đã ghim'])
  expect(navText()).toEqual(['Mai', 'Công nợ', 'Hà', 'Tín'])
})

test('chuột phải bot mở menu, chọn section gọi onMove', async () => {
  const onMove = vi.fn()
  render(<Sidebar {...base} bots={sectionBots()} sections={SECTIONS} onMove={onMove} />)
  fireEvent.contextMenu(screen.getByText('Tín').closest('.bot-row')!)
  expect(screen.getByRole('menu')).toBeTruthy()
  await userEvent.click(screen.getByRole('menuitem', { name: 'Báo cáo' }))
  expect(onMove).toHaveBeenCalledWith('tin', 's-a')
  expect(screen.queryByRole('menu')).toBeNull()
})

test('menu bot có Bỏ khỏi section khi bot đang trong section; Escape và bấm ra ngoài đóng menu', async () => {
  const onMove = vi.fn()
  render(<Sidebar {...base} bots={sectionBots()} sections={SECTIONS} onMove={onMove} />)
  fireEvent.contextMenu(screen.getByText('Tín').closest('.bot-row')!)
  expect(document.activeElement?.textContent).toContain('Báo cáo')
  await userEvent.click(screen.getByRole('menuitem', { name: 'Bỏ khỏi section' }))
  expect(onMove).toHaveBeenCalledWith('tin', null)
  fireEvent.contextMenu(screen.getByText('Aris').closest('.bot-row')!)
  expect(screen.queryByRole('menuitem', { name: 'Bỏ khỏi section' })).toBeNull()
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('menu')).toBeNull()
  fireEvent.contextMenu(screen.getByText('Aris').closest('.bot-row')!)
  await userEvent.click(document.body)
  expect(screen.queryByRole('menu')).toBeNull()
})

test('Section mới tạo rồi chuyển bot', async () => {
  const onCreateSection = vi.fn()
  render(<Sidebar {...base} bots={sectionBots()} sections={SECTIONS} onCreateSection={onCreateSection} />)
  fireEvent.contextMenu(screen.getByText('Tín').closest('.bot-row')!)
  await userEvent.click(screen.getByRole('menuitem', { name: 'Section mới' }))
  await userEvent.type(screen.getByLabelText('Tên section'), 'Kho{Enter}')
  expect(onCreateSection).toHaveBeenCalledWith('tin', 'Kho')
  expect(screen.queryByRole('menu')).toBeNull()
})

test('menu tiêu đề section: Đổi tên và Xoá section', async () => {
  const onRemoveSection = vi.fn(), onRenameSection = vi.fn()
  render(<Sidebar {...base} bots={sectionBots()} sections={SECTIONS} onRemoveSection={onRemoveSection} onRenameSection={onRenameSection} />)
  await userEvent.click(screen.getByRole('button', { name: 'Tuỳ chọn section Công nợ' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Xoá section' }))
  expect(onRemoveSection).toHaveBeenCalledWith('s-b')
  await userEvent.click(screen.getByRole('button', { name: 'Tuỳ chọn section Công nợ' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Đổi tên' }))
  const input = screen.getByLabelText('Tên section')
  await userEvent.clear(input)
  await userEvent.type(input, 'Phải thu{Enter}')
  expect(onRenameSection).toHaveBeenCalledWith('s-b', 'Phải thu')
})

test('giữ lâu trên điện thoại mở menu', () => {
  vi.useFakeTimers()
  render(<Sidebar {...base} bots={sectionBots()} sections={SECTIONS} />)
  const row = screen.getByText('Tín').closest('.bot-row')!
  fireEvent.touchStart(row, { touches: [{ clientX: 40, clientY: 80 }] })
  act(() => { vi.advanceTimersByTime(500) })
  expect(screen.getByRole('menu')).toBeTruthy()
})

test('chạm ngắn không mở menu', () => {
  vi.useFakeTimers()
  render(<Sidebar {...base} bots={sectionBots()} sections={SECTIONS} />)
  const row = screen.getByText('Tín').closest('.bot-row')!
  fireEvent.touchStart(row, { touches: [{ clientX: 40, clientY: 80 }] })
  act(() => { vi.advanceTimersByTime(200) })
  fireEvent.touchEnd(row)
  act(() => { vi.advanceTimersByTime(500) })
  expect(screen.queryByRole('menu')).toBeNull()
})

test('nhóm nằm trên bot, có linh vật thành viên, tin cuối kèm tên bot, số chưa đọc', () => {
  const g = { id: 'g1', threadId: 't', spaceId: 's1', name: 'Kế toán tháng 10', mainBotId: 'b1', people: [], helperReady: true, unread: 3, running: [], canManage: true,
    members: [{ botId: 'b1', name: 'Tín', mascot: 'tron', usable: true, autoReply: true }, { botId: 'b2', name: 'Hà', mascot: 'vuong', usable: true, autoReply: true }],
    last: { text: 'Đã gửi bảng tổng hợp.', role: 'bot' as const, at: new Date(), botId: 'b2', authorId: null, authorName: null } }
  render(<Sidebar {...base} bots={[bot('b1', 'Tín'), bot('b2', 'Hà')]} groups={[g]} activeGroupId={null} onCreateGroup={() => {}} />)
  const names = [...document.querySelectorAll('nav .group-row .name, nav .bot-row .name')].map((e) => e.textContent)
  expect(names).toEqual(['Kế toán tháng 10', 'Tín', 'Hà'])
  expect(screen.getByText('Hà: Đã gửi bảng tổng hợp.')).toBeTruthy()
  expect(document.querySelector('.group-row .unread')?.textContent).toBe('3 tin chưa đọc')
  expect(document.querySelectorAll('.group-row .mascot')).toHaveLength(2)
  expect([...document.querySelectorAll('nav .sect > span:first-child')].map((e) => e.textContent)).toEqual(['Nhóm', 'Chưa xếp'])
})

test('nhóm có bot đang chạy', () => {
  const g = { id: 'g1', threadId: 't', spaceId: 's1', name: 'N', mainBotId: 'b1', people: [], helperReady: true, unread: 0, running: ['b1', 'b2'], canManage: true, last: null,
    members: [{ botId: 'b1', name: 'Tín', mascot: 'tron', usable: true, autoReply: true }, { botId: 'b2', name: 'Hà', mascot: 'vuong', usable: true, autoReply: true }] }
  render(<Sidebar {...base} bots={[]} groups={[g]} activeGroupId={null} onCreateGroup={() => {}} />)
  expect(screen.getByText('Tín và 1 bot khác đang làm…')).toBeTruthy()
})

test('space không có nhóm thì không có nhãn Nhóm; tin cuối của người là "Bạn: …"; bấm nhóm mở trang nhóm', async () => {
  const g = { id: 'g9', threadId: 't', spaceId: 's1', name: 'Chốt sổ', mainBotId: 'b1', people: [], helperReady: true, unread: 0, running: ['b1'], canManage: true,
    members: [{ botId: 'b1', name: 'Tín', mascot: 'tron', usable: true, autoReply: true }, { botId: 'b2', name: 'Hà', mascot: 'vuong', usable: true, autoReply: true }],
    last: { text: 'Xong chưa?', role: 'user' as const, at: new Date(), botId: null, authorId: 'u1', authorName: 'Minh Anh' } }
  const { unmount } = render(<Sidebar {...base} bots={[bot('b1', 'Tín')]} groups={[]} activeGroupId={null} onCreateGroup={() => {}} />)
  expect(screen.queryByText('Nhóm')).toBeNull()
  unmount()
  render(<Sidebar {...base} bots={[]} groups={[{ ...g, running: [] }]} activeGroupId={null} onCreateGroup={() => {}} />)
  expect(screen.getByText('Bạn: Xong chưa?')).toBeTruthy()
  await userEvent.click(screen.getByRole('link', { name: /^Chốt sổ/ }))
  expect(location.pathname).toBe('/app/g/g9')
})

test('tin cuối của người khác: tên người nếu biết, không thì chỉ chữ', () => {
  const g = { id: 'g8', threadId: 't', spaceId: 's1', name: 'Chốt sổ', mainBotId: 'b1', people: [], helperReady: true, unread: 0, running: [], canManage: true,
    members: [{ botId: 'b1', name: 'Tín', mascot: 'tron', usable: true, autoReply: true }, { botId: 'b2', name: 'Hà', mascot: 'vuong', usable: true, autoReply: true }],
    last: { text: 'Gửi khách nhé', role: 'user' as const, at: new Date(), botId: null, authorId: 'u2', authorName: 'Bảo' } }
  const { unmount } = render(<Sidebar {...base} bots={[]} groups={[g]} activeGroupId={null} onCreateGroup={() => {}} />)
  expect(screen.getByText('Bảo: Gửi khách nhé')).toBeTruthy()
  unmount()
  render(<Sidebar {...base} bots={[]} groups={[{ ...g, last: { ...g.last, authorName: null } }]} activeGroupId={null} onCreateGroup={() => {}} />)
  expect(screen.getByText('Gửi khách nhé')).toBeTruthy()
  expect(screen.queryByText(/Bạn:/)).toBeNull()
})

test('chưa tải xong me: tin cuối của người chỉ hiện chữ, không ghi tên (có thể là tin của chính mình)', () => {
  const g = { id: 'g7', threadId: 't', spaceId: 's1', name: 'Chốt sổ', mainBotId: 'b1', people: [], helperReady: true, unread: 0, running: [], canManage: true,
    members: [{ botId: 'b1', name: 'Tín', mascot: 'tron', usable: true, autoReply: true }, { botId: 'b2', name: 'Hà', mascot: 'vuong', usable: true, autoReply: true }],
    last: { text: 'Xong chưa?', role: 'user' as const, at: new Date(), botId: null, authorId: 'u1', authorName: 'Minh Anh' } }
  render(<Sidebar {...base} me={undefined} bots={[]} groups={[g]} activeGroupId={null} onCreateGroup={() => {}} />)
  expect(screen.getByText('Xong chưa?')).toBeTruthy()
  expect(screen.queryByText(/Minh Anh:/)).toBeNull()
})

test('menu +: focus mục đầu, mũi tên đi giữa các mục, Esc trả focus về nút +; không có onCreateGroup thì không có Nhóm mới', async () => {
  const { unmount } = render(<Sidebar {...base} bots={[]} groups={[]} activeGroupId={null} onCreateGroup={() => {}} />)
  const plus = screen.getByRole('button', { name: 'Tạo mới' })
  await userEvent.click(plus)
  expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Bot mới' }))
  await userEvent.keyboard('{ArrowDown}')
  expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Nhóm mới' }))
  await userEvent.keyboard('{ArrowDown}')
  expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Bot mới' }))
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('menu')).toBeNull()
  expect(document.activeElement).toBe(plus)
  unmount()
  render(<Sidebar {...base} bots={[]} groups={[]} activeGroupId={null} />)
  await userEvent.click(screen.getByRole('button', { name: 'Tạo mới' }))
  expect(screen.queryByRole('menuitem', { name: 'Nhóm mới' })).toBeNull()
})

test('nút + mở menu Bot mới và Nhóm mới', async () => {
  let made = ''
  render(<Sidebar {...base} bots={[]} groups={[]} activeGroupId={null} onCreate={() => { made = 'bot' }} onCreateGroup={() => { made = 'group' }} />)
  const plus = screen.getByRole('button', { name: 'Tạo mới' })
  expect(plus.getAttribute('aria-expanded')).toBe('false')
  await userEvent.click(plus)
  expect(screen.getAllByRole('menuitem').map((e) => e.textContent)).toEqual(['Bot mới', 'Nhóm mới'])
  await userEvent.click(screen.getByRole('menuitem', { name: 'Nhóm mới' }))
  expect(made).toBe('group')
  expect(screen.queryByRole('menu')).toBeNull()
  await userEvent.click(plus)
  await userEvent.click(screen.getByRole('menuitem', { name: 'Bot mới' }))
  expect(made).toBe('bot')
})

test('menu + có Nhập bot từ tệp ở cuối, gọi onImport', async () => {
  let made = ''
  render(<Sidebar {...base} bots={[]} groups={[]} activeGroupId={null} onCreateGroup={() => {}} onImport={() => { made = 'import' }} />)
  await userEvent.click(screen.getByRole('button', { name: 'Tạo mới' }))
  expect(screen.getAllByRole('menuitem').map((e) => e.textContent)).toEqual(['Bot mới', 'Nhóm mới', 'Nhập bot từ tệp'])
  await userEvent.click(screen.getByRole('menuitem', { name: 'Nhập bot từ tệp' }))
  expect(made).toBe('import')
  expect(screen.queryByRole('menu')).toBeNull()
})

test('menu bot: Nhân bản, Lưu trữ, section, Xoá theo thứ tự bản vẽ', async () => {
  const calls: unknown[][] = []
  render(<Sidebar {...base} bots={[bot('tin', 'Tín', { sectionId: 's-b', canManage: true })]} sections={SECTIONS}
    onArchive={(id) => calls.push(['archive', id])} onDelete={(id) => calls.push(['delete', id])} onDuplicate={(id) => calls.push(['duplicate', id])} />)
  fireEvent.contextMenu(screen.getByText('Tín').closest('.bot-row')!)
  const menu = screen.getByRole('menu', { name: 'Menu của Tín' })
  expect(within(menu).getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['Nhân bản', 'Lưu trữ', 'Báo cáo', 'Công nợ', 'Bỏ khỏi section', 'Section mới', 'Xoá Tín'])
  expect(within(menu).getByText('Chuyển vào section')).toBeTruthy()
  await userEvent.click(within(menu).getByRole('menuitem', { name: 'Lưu trữ' }))
  expect(calls).toEqual([['archive', 'tin']])
  fireEvent.contextMenu(screen.getByText('Tín').closest('.bot-row')!)
  await userEvent.click(screen.getByRole('menuitem', { name: 'Xoá Tín' }))
  expect(calls).toEqual([['archive', 'tin'], ['delete', 'tin']])
  expect(screen.queryByRole('menu')).toBeNull()
  fireEvent.contextMenu(screen.getByText('Tín').closest('.bot-row')!)
  await userEvent.click(screen.getByRole('menuitem', { name: 'Nhân bản' }))
  expect(calls.at(-1)).toEqual(['duplicate', 'tin'])
  expect(screen.queryByRole('menu')).toBeNull()
})

test('Nhân bản đứng đầu menu cả với Aris; bot không quản lý được thì không có', () => {
  render(<Sidebar {...base} arisBotId="aris" bots={[bot('aris', 'Aris', { canManage: true }), bot('ha', 'Hà', { canManage: false })]} onArchive={() => {}} onDelete={() => {}} onDuplicate={() => {}} />)
  fireEvent.contextMenu(screen.getByText('Aris').closest('.bot-row')!)
  expect(within(screen.getByRole('menu', { name: 'Menu của Aris' })).getAllByRole('menuitem')[0]?.textContent).toBe('Nhân bản')
  fireEvent.keyDown(document, { key: 'Escape' })
  fireEvent.contextMenu(screen.getByText('Hà').closest('.bot-row')!)
  expect(within(screen.getByRole('menu', { name: 'Menu của Hà' })).getAllByRole('menuitem').map((m) => m.textContent)).not.toContain('Nhân bản')
})

test('Aris và bot không quản lý được: không có Lưu trữ, Xoá', () => {
  render(<Sidebar {...base} arisBotId="aris" bots={[bot('aris', 'Aris', { canManage: true }), bot('ha', 'Hà', { canManage: false })]} onArchive={() => {}} onDelete={() => {}} />)
  for (const name of ['Aris', 'Hà']) {
    fireEvent.contextMenu(screen.getByText(name).closest('.bot-row')!)
    const items = within(screen.getByRole('menu', { name: `Menu của ${name}` })).getAllByRole('menuitem').map((m) => m.textContent)
    expect(items).not.toContain('Lưu trữ'); expect(items).not.toContain(`Xoá ${name}`)
    fireEvent.keyDown(document, { key: 'Escape' })
  }
})

test('menu bot: mũi tên đi giữa các mục, Escape trả focus về chỗ cũ', async () => {
  render(<Sidebar {...base} bots={[bot('tin', 'Tín', { sectionId: 's-b' })]} sections={SECTIONS} onArchive={() => {}} onDelete={() => {}} />)
  const row = screen.getByText('Tín').closest('.bot-row') as HTMLElement
  row.focus()
  fireEvent.contextMenu(row)
  expect(document.activeElement?.textContent).toBe('Lưu trữ')
  await userEvent.keyboard('{ArrowDown}')
  expect(document.activeElement?.textContent).toBe('Báo cáo')
  await userEvent.keyboard('{ArrowUp}{ArrowUp}')
  expect(document.activeElement?.textContent).toBe('Xoá Tín')
  await userEvent.keyboard('{Home}')
  expect(document.activeElement?.textContent).toBe('Lưu trữ')
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('menu')).toBeNull()
  expect(document.activeElement).toBe(row)
})

test('thông báo ở cuối sidebar, ngay trên chân', () => {
  render(<Sidebar {...base} bots={[bot('tin', 'Tín')]} toast={{ text: 'Đã lưu trữ Tín', onUndo: () => {}, onDone: () => {} }} />)
  const t = screen.getByRole('status')
  expect(t.textContent).toContain('Đã lưu trữ Tín')
  expect(t.closest('.sidebar-toast')?.nextElementSibling?.classList.contains('sidebar-foot')).toBe(true)
})

test('menu + có Space mới ở cuối khi có onCreateSpace; bấm gọi onCreateSpace', async () => {
  let made = ''
  render(<Sidebar {...base} bots={[]} groups={[]} activeGroupId={null} onCreateGroup={() => {}} onImport={() => {}} onCreateSpace={() => { made = 'space' }} />)
  await userEvent.click(screen.getByRole('button', { name: 'Tạo mới' }))
  expect(screen.getAllByRole('menuitem').map((e) => e.textContent)).toEqual(['Bot mới', 'Nhóm mới', 'Nhập bot từ tệp', 'Space mới'])
  await userEvent.click(screen.getByRole('menuitem', { name: 'Space mới' }))
  expect(made).toBe('space')
  expect(screen.queryByRole('menu')).toBeNull()
})

test('Sidebar: chấm Cần xem chỉ để báo; dòng bot cần xem (không chờ) trỏ ?tab=ratings', async () => {
  const w = { kind: 'tool-approval', messageId: 'm', runId: 'r' }
  render(<Sidebar {...base} bots={[
    bot('a', 'Lan', { needsReview: { down: 3, failed: 2, since: new Date(), version: null } }),
    bot('b', 'Mai', { needsReview: { down: 1, failed: 0, since: new Date(), version: 2 }, waiting: w }),
    bot('c', 'Tú'),
  ]} />)
  const dots = document.querySelectorAll('.review-dot')
  expect(dots).toHaveLength(1)
  expect(dots[0]?.getAttribute('title')).toBe('Cần xem: 3 👎, 2 lượt lỗi')
  expect(dots[0]?.getAttribute('aria-hidden')).toBe('true')
  expect(dots[0]?.parentElement?.querySelector('.visually-hidden')?.textContent).toContain('cần xem: 3 👎, 2 lượt lỗi')
  const href = (n: string) => screen.getByRole('link', { name: new RegExp(`^${n}`) }).getAttribute('href')
  expect(href('Lan')).toBe('/app/a?tab=ratings')
  expect(href('Mai')).toBe('/app/b')
  expect(href('Tú')).toBe('/app/c')
})

