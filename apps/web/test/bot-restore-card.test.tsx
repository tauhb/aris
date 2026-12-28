import { render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, test, vi } from 'vitest'
import { type Rpc, RpcContext } from '../src/lib/rpc.ts'
import { BotRestoreCard, type BotRestoreCardData } from '../src/shell/BotRestoreCard.tsx'
import { ThreadAccess } from '../src/shell/ThreadAccess.tsx'

const card = (o: Partial<BotRestoreCardData> = {}): BotRestoreCardData => ({
  kind: 'bot-restore', id: 'c1', botId: 'b1', version: 13, live: 14, reason: 'bản 14 hay đồng ý giảm giá khi khách ép.',
  changes: ['chỉ dẫn', 'thêm skill doc-hoa-don'], widens: [], state: 'waiting', ...o,
})

function setup(c: BotRestoreCardData, o: { canControl?: boolean; restoreError?: unknown } = {}) {
  const restore = vi.fn(async () => { if (o.restoreError) throw o.restoreError; return { version: 15, skipped: [] } })
  const dismissCard = vi.fn(async () => ({ ok: true as const }))
  const rpc = { bots: { versions: { restore, dismissCard, list: async () => ({ live: 14, items: [], hasMore: false }) } } } as unknown as Rpc
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RpcContext.Provider value={rpc}>
        <ThreadAccess.Provider value={{ readOnly: false, personName: null, canControl: o.canControl ?? true }}>
          <BotRestoreCard card={c} messageId="m1" botName="Tín" />
        </ThreadAccess.Provider>
      </RpcContext.Provider>
    </QueryClientProvider>,
  )
  return { restore, dismissCard }
}

test('đề xuất nới quyền: không có nút duyệt tại chỗ, chỉ Mở ở ngăn bot và Bỏ qua', () => {
  setup(card({ version: 12, widens: ['chế độ duyệt Tự động', 'bật lại browser'] }))
  expect(screen.getByText('Tín đề xuất quay về bản 12')).toBeTruthy()
  expect(screen.getByText(/Bản 12 cho bot quyền rộng hơn \(chế độ duyệt Tự động, bật lại browser\)\. Mở ngăn bot để xem kỹ và xác nhận\./)).toBeTruthy()
  expect(screen.queryByRole('button', { name: /^Quay về bản/ })).toBeNull()
  expect(screen.getByRole('button', { name: 'Mở ở ngăn bot' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Bỏ qua' })).toBeTruthy()
})

test('đề xuất thường: duyệt gọi restore với expectLive của thẻ, không nới quyền, kèm fromMessageId; thêm dòng skill giữ nguyên', async () => {
  const s = setup(card())
  expect(screen.getByText('Nội dung skill giữ nguyên (đổi ở ngăn bot nếu cần)')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Quay về bản 13' }))
  await waitFor(() => expect(s.restore).toHaveBeenCalledWith({ botId: 'b1', version: 13, expectLive: 14, restoreSkills: [], acceptWiden: false, fromMessageId: 'm1' }))
  expect(await screen.findByText(/Đã quay về bản 13 · thành bản 15/)).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Hoàn tác' })).toBeTruthy()
})

test('CONFLICT hiện câu mở ngăn bot xem lại', async () => {
  setup(card(), { restoreError: Object.assign(new Error('x'), { code: 'CONFLICT' }) })
  await userEvent.click(screen.getByRole('button', { name: 'Quay về bản 13' }))
  expect((await screen.findByRole('alert')).textContent).toBe('Bot đã đổi sau đề xuất, mở ngăn bot để xem lại')
})

test('Bỏ qua gọi dismissCard; người không điều khiển được bot chỉ thấy chữ chờ', async () => {
  const s = setup(card())
  await userEvent.click(screen.getByRole('button', { name: 'Bỏ qua' }))
  await waitFor(() => expect(s.dismissCard).toHaveBeenCalledWith({ botId: 'b1', messageId: 'm1' }))
})

test('người không có quyền điều khiển không thấy nút', () => {
  setup(card(), { canControl: false })
  expect(screen.queryByRole('button')).toBeNull()
  expect(screen.getByText('Chờ chủ bot duyệt')).toBeTruthy()
})
