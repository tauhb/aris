// GĐ 1 Task 14: trang "Chờ bạn".
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'
import type { WaitingItem } from '@aris/contracts'
import { WaitingPage } from '../src/pages/WaitingPage.tsx'
import { parseRoute } from '../src/lib/route.ts'
import { BottomBar } from '../src/shell/BottomBar.tsx'
import { NavRail } from '../src/shell/NavRail.tsx'
import { fakeRpc } from './fake-rpc.ts'
import { mountWith } from './render-rpc.tsx'

const item = (o: Partial<WaitingItem> = {}): WaitingItem => ({
  botId: 'b1', botName: 'Lan', threadId: 't1', messageId: 'm1', runId: 'r1', kind: 'app-public', late: false, since: new Date().toISOString(),
  card: { kind: 'app-public', id: 'c1', botId: 'b1', pageId: 'p1', pageName: 'Bảng giá', version: 2, state: 'waiting' },
  expiresAt: new Date(Date.now() + 3 * 3_600_000 - 60_000).toISOString(), place: { kind: 'group', name: 'Đội bán hàng', link: '/app/g/g1' }, parked: false, parkReason: null, canRaise: false, role: 'assignee', forName: null, ...o,
})
const waiting = (cards: WaitingItem[], focus: { by: string | null } | null = null) => ({ cards, workflows: [], focus })
afterEach(() => { cleanup(); history.replaceState(null, '', '/'); localStorage.clear() })

it('parseRoute hiểu /app/waiting', () => {
  expect(parseRoute('/app/waiting?card=m1')).toEqual({ name: 'app', botId: null, page: { kind: 'waiting' } })
})

describe('trang Chờ bạn', () => {
  it('mỗi dòng có bot, nơi phát sinh, hạn còn lại, link về đúng cuộc chat; thẻ đỗ có nhãn', async () => {
    mountWith(fakeRpc({ waiting: waiting([
      item({ parked: true, parkReason: 'approval' }),
      item({ messageId: 'm2', place: { kind: 'private', name: '', link: '/app/b1' }, card: { kind: 'ask', id: 'c2', botId: 'b1', question: 'Chốt ngày nào?', options: [], multiple: false, allowText: true, state: 'waiting' }, kind: 'ask' }),
      item({ messageId: 'm3', place: { kind: 'room', name: 'Kho', link: null }, late: true, expiresAt: null, kind: 'ask', card: { kind: 'ask', id: 'c3', botId: 'b1', question: 'Gửi ai?', state: 'timeout' } }),
    ]) }), <WaitingPage />)
    const rows = await screen.findAllByRole('listitem')
    expect(rows).toHaveLength(3)
    expect(within(rows[0]!).getByText('Lan · Nhóm Đội bán hàng')).toBeTruthy()
    expect(within(rows[0]!).getByText('Còn 3 giờ')).toBeTruthy()
    expect(within(rows[0]!).getByText('Hệ thống đã khởi động lại, duyệt xong bot sẽ chạy tiếp')).toBeTruthy()
    expect(within(rows[0]!).getByRole('link', { name: 'Mở trong hội thoại' }).getAttribute('href')).toBe('/app/g/g1')
    expect(within(rows[1]!).getByText('Lan · Chat riêng')).toBeTruthy()
    expect(within(rows[1]!).getByText('Chốt ngày nào?')).toBeTruthy()
    expect(within(rows[2]!).getByText('Lan · Phòng Kho')).toBeTruthy()
    expect(within(rows[2]!).getByText('Bot đã thôi chờ', { selector: '.today-tag' })).toBeTruthy()
    expect(within(rows[2]!).queryByText(/^Còn /)).toBeNull()
  })

  it('duyệt tại chỗ gọi RPC sẵn có, thẻ biến mất', async () => {
    const data = waiting([item({ card: { kind: 'app-public', id: 'c1', botId: 'b1', pageId: 'p1', title: 'Doanh số', version: 2, pin: false, expiresAt: null, needPassword: false, tainted: false, state: 'waiting' } })])
    const f = fakeRpc({ waiting: data })
    const answered: unknown[] = []
    f.rpc.apps = { answerPublic: async (i: unknown) => { answered.push(i); data.cards.length = 0; return { ok: true } }, get: async () => ({ page: { id: 'p1', public: false, hasPassword: false, expiresAt: null, expired: false }, versions: [] }) } as never
    f.rpc.bots.list = async () => [{ id: 'b1', name: 'Lan', mascot: 'aris', canManage: true }] as never
    mountWith(f, <WaitingPage />)
    await userEvent.click(await screen.findByRole('button', { name: 'Duyệt và mở link' }))
    await waitFor(() => expect(answered).toEqual([{ cardId: 'c1', decision: 'approved' }]))
    expect(await screen.findByText('Không có gì đang chờ bạn')).toBeTruthy()
  })

  it('trống, đang tải, lỗi', async () => {
    mountWith(fakeRpc(), <WaitingPage />)
    expect(screen.getByRole('status', { name: 'Đang tải' })).toBeTruthy()
    expect(await screen.findByText('Không có gì đang chờ bạn')).toBeTruthy()
    cleanup()
    const f = fakeRpc({ waitingError: true })
    mountWith(f, <WaitingPage />)
    expect(await screen.findByText('Không tải được danh sách đang chờ.')).toBeTruthy()
    const n = f.calls.filter(([x]) => x === 'waiting.list').length
    await userEvent.click(screen.getByRole('button', { name: 'Thử lại' }))
    await waitFor(() => expect(f.calls.filter(([x]) => x === 'waiting.list').length).toBeGreaterThan(n))
  })

  it('?card= làm nổi đúng thẻ và gửi mã thẻ lên máy chủ', async () => {
    history.replaceState(null, '', '/app/waiting?card=m2')
    const f = fakeRpc({ waiting: waiting([item(), item({ messageId: 'm2' })]) })
    mountWith(f, <WaitingPage />)
    const rows = await screen.findAllByRole('listitem')
    expect(rows.map((r) => r.getAttribute('data-focus'))).toEqual([null, 'true'])
    expect(f.calls).toContainEqual(['waiting.list', { card: 'm2' }])
  })

  it.each([['Thảo', 'Việc này đã được Thảo xử lý.'], [null, 'Việc này không còn chờ bạn.']])('thẻ đã xử lý (%s) thì nói rõ', async (by, text) => {
    history.replaceState(null, '', '/app/waiting?card=gone')
    mountWith(fakeRpc({ waiting: waiting([], { by }) }), <WaitingPage />)
    expect(await screen.findByText(text)).toBeTruthy()
  })
})

describe('huy hiệu Chờ bạn', () => {
  const props = { waiting: 2, area: 'bot' as const, inbox: null, me: { name: 'A' }, theme: 'dark' as const, onToggleTheme: () => {}, onSettings: () => {}, onSignOut: () => {} }
  it('thanh bên và thanh dưới hiện số, dẫn tới /app/waiting', () => {
    for (const Bar of [NavRail, BottomBar]) {
      mountWith(fakeRpc(), <Bar {...props} />)
      expect(screen.getByRole('link', { name: 'Chờ bạn, 2 việc chờ' }).getAttribute('href')).toBe('/app/waiting')
      cleanup()
    }
  })
})

it('GĐ 3: lượt đỗ vì ngân sách không có câu khởi động lại; thẻ có Nâng trần theo quyền và Huỷ việc', async () => {
  const card = { kind: 'budget_stop', id: 'c9', botId: 'b1', state: 'waiting', scope: 'org', scopeId: 'o1', name: '', spentUsd: 10, limitUsd: 10, resetsAt: '2026-12-01', needUsd: 1, expiresAt: '2026-12-31T00:00:00Z' }
  mountWith(fakeRpc({ waiting: waiting([item({ kind: 'budget_stop', card, parked: true, parkReason: 'budget', canRaise: false })]) }), <WaitingPage />)
  expect(await screen.findByText('Đang chờ ngân sách')).toBeTruthy()
  expect(screen.queryByText(/khởi động lại/)).toBeNull()
  expect(screen.getByRole('button', { name: 'Huỷ việc' })).toBeTruthy()
  expect(screen.queryByRole('link', { name: 'Nâng trần' })).toBeNull()
})
