import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, test } from 'vitest'
import { RpcContext } from '../src/lib/rpc.ts'
import { Settings } from '../src/settings/Settings.tsx'
import { fakeRpc } from './fake-rpc.ts'

const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date())
const row = (o: object) => ({ period: day, botId: 'lan', model: 'c1/deepseek-flash', kind: 'turn', inputTokens: 100, outputTokens: 20, cacheReadTokens: 900, cacheWriteTokens: 0, calls: 3, units: 0, costUsd: 0, unpricedCalls: 0, estimatedCalls: 0, ...o })
const SAMPLE = {
  scope: 'org' as const, timezone: 'Asia/Ho_Chi_Minh',
  rows: [row({}), row({ kind: 'compaction', inputTokens: 40, cacheReadTokens: 0, calls: 1 }), row({ botId: 'tin', model: 'gone/gemini', inputTokens: 500, cacheWriteTokens: 7 })],
  bots: [
    { id: 'lan', name: 'Lan', mascot: 'lam', spaceName: 'Kế toán', archived: false },
    { id: 'tin', name: 'Tín', mascot: 'tin', spaceName: 'Kế toán', archived: true },
  ],
  credentials: [{ id: 'c1', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', scope: 'org' as const, authKind: 'api_key' as const }],
  money: { currency: 'USD' as const, vndPerUsd: null },
}
const mount = (f: ReturnType<typeof fakeRpc>) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RpcContext.Provider value={f.rpc}><Settings section="usage" onClose={() => {}} /></RpcContext.Provider></QueryClientProvider>)
const reports = (f: ReturnType<typeof fakeRpc>) => f.calls.filter(([n]) => n === 'usage.report').map(([, i]) => i)

test('Usage: tab kỳ gọi lại API; bấm bot thì số theo bot đó; đổi sang Loại lời gọi vẫn giữ lọc', async () => {
  const f = fakeRpc({ usage: SAMPLE })
  mount(f)
  expect(await screen.findByRole('heading', { name: 'Usage' })).toBeTruthy()
  await screen.findByText('Tín')
  await userEvent.click(screen.getByRole('tab', { name: /^Token, chưa gồm cache/ }))
  expect(reports(f).at(-1)).toMatchObject({ grain: 'day', to: day })
  expect(screen.getByTestId('usage-token').textContent).toBe('700')
  await userEvent.click(screen.getByRole('button', { name: /^Lan/ }))
  expect(screen.getByTestId('usage-token').textContent).toBe('180')
  expect(screen.getByRole('button', { name: 'Bỏ lọc Lan' })).toBeTruthy()
  await userEvent.click(screen.getByRole('tab', { name: 'Loại lời gọi' }))
  expect(screen.getByRole('button', { name: /^Nén hội thoại/ })).toBeTruthy()
  expect(screen.getByText(/Lan: Lượt chính chiếm 67% token/)).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Bỏ lọc Lan' }))
  expect(screen.getByTestId('usage-token').textContent).toBe('700')
  await userEvent.click(screen.getByRole('tab', { name: 'Tuần' }))
  await waitFor(() => expect(reports(f).at(-1)).toMatchObject({ grain: 'week' }))
})

test('Usage: dòng Cộng bằng số Token trên cùng; bot lưu trữ và nhà cung cấp đã gỡ vẫn hiện; tiền hiện ở cột Chi phí', async () => {
  mount(fakeRpc({ usage: SAMPLE }))
  const lead = await screen.findByTestId('usage-token')
  expect(within(screen.getByRole('table')).getByTestId('usage-foot-token').textContent).toBe(lead.textContent)
  expect(screen.getByText('Kế toán · đã lưu trữ')).toBeTruthy()
  await userEvent.click(screen.getByRole('tab', { name: 'Model' }))
  expect(screen.getByText('Nhà cung cấp đã gỡ')).toBeTruthy()
  expect(screen.getAllByText('ghi 7').length).toBeGreaterThan(0)
  expect(screen.getByRole('columnheader', { name: 'Chi phí' })).toBeTruthy()
})

test('Usage: bấm cột trên biểu đồ thì lọc theo kỳ đó, bấm lại thì bỏ', async () => {
  mount(fakeRpc({ usage: SAMPLE }))
  await userEvent.click(await screen.findByRole('tab', { name: /^Token, chưa gồm cache/ }))
  const bar = screen.getAllByRole('button', { name: /700 token/ })[0]
  await userEvent.click(bar)
  expect(screen.getByRole('button', { name: new RegExp(`^Bỏ lọc ${day.slice(8, 10)}/${day.slice(5, 7)}`) })).toBeTruthy()
  await userEvent.click(screen.getAllByRole('button', { name: /700 token/ })[0])
  expect(screen.queryByRole('button', { name: /^Bỏ lọc/ })).toBeNull()
})

test('Usage: sổ trống giữ khung và nói một câu; lỗi nằm trong khối, có nút thử lại', async () => {
  mount(fakeRpc({ usage: { ...SAMPLE, rows: [], bots: [] } }))
  expect(await screen.findByText(/Chưa có lời gọi model nào/)).toBeTruthy()
  expect(screen.getByTestId('usage-token').textContent).toBe('0')
  cleanup()
  mount(fakeRpc({ usageError: new Error('hỏng') }))
  expect(await screen.findByRole('button', { name: 'Thử lại' })).toBeTruthy()
})

test('Usage: nhà cung cấp riêng không có URL vẫn hiện tên, ghi rõ là riêng để tách khỏi của công ty', async () => {
  const f = fakeRpc({ usage: { ...SAMPLE, rows: [row({ model: 'c2/llama' }), row({ botId: 'tin' })], credentials: [...SAMPLE.credentials, { id: 'c2', label: 'Ollama của Hà', baseUrl: null, scope: 'personal' as const, authKind: 'api_key' as const }] } })
  mount(f)
  await userEvent.click(await screen.findByRole('tab', { name: 'Model' }))
  expect(await screen.findByText('Ollama của Hà · riêng')).toBeTruthy()
  expect(screen.getByText('DeepSeek')).toBeTruthy()
})

test('Usage: dòng embedding của Kho hiện "Kho kiến thức" (bộ công ty: "Kho kiến thức công ty"), không phải "Bot đã xoá"; loại có nhãn Embedding Kho', async () => {
  const kbRows = {
    ...SAMPLE,
    rows: [...SAMPLE.rows,
      row({ botId: 'kb:k-org', model: 'c1/text-embedding-3-small', kind: 'embedding', inputTokens: 300, outputTokens: 0, cacheReadTokens: 0, calls: 2 }),
      row({ botId: 'kb:k-sp', model: 'c1/text-embedding-3-small', kind: 'embedding', inputTokens: 200, outputTokens: 0, cacheReadTokens: 0, calls: 1 }),
      row({ botId: 'kb:try', model: 'c1/text-embedding-3-small', kind: 'embedding', inputTokens: 5, outputTokens: 0, cacheReadTokens: 0, calls: 1 }),
      row({ botId: 'kb:k-gone', model: 'c1/text-embedding-3-small', kind: 'embedding', inputTokens: 4, outputTokens: 0, cacheReadTokens: 0, calls: 1 })],
    kb: [{ id: 'k-org', name: 'Quy chế', org: true }, { id: 'k-sp', name: 'Sổ tay bán hàng', org: false }],
  }
  mount(fakeRpc({ usage: kbRows as never }))
  expect(await screen.findByText('Kho kiến thức công ty')).toBeTruthy()
  expect(screen.getByText('Quy chế')).toBeTruthy()
  expect(screen.getByText('Sổ tay bán hàng')).toBeTruthy()
  expect(screen.getByText('Thử tìm')).toBeTruthy()
  expect(screen.getAllByText('Kho kiến thức').length).toBe(3)
  expect(screen.queryByText('Bot đã xoá')).toBeNull()
  await userEvent.click(screen.getByRole('tab', { name: 'Loại lời gọi' }))
  expect(screen.getByRole('button', { name: /^Embedding Kho/ })).toBeTruthy()
  expect(screen.getByText('Nạp và tìm tài liệu trong Kho kiến thức')).toBeTruthy()
})

test('kbLabel: kb:gap và kb:fact không bị coi là id bộ', async () => {
  const { kbLabel } = await import('../src/settings/usage/rollup.ts')
  expect(kbLabel({ kb: [] }, 'kb:gap')).toEqual({ name: 'Kho kiến thức', sub: 'Nháp FAQ' })
  expect(kbLabel({ kb: [] }, 'kb:fact')).toEqual({ name: 'Kho kiến thức', sub: 'Kiểm độ phủ' })
  expect(kbLabel({ kb: [] }, 'kb:try')).toEqual({ name: 'Kho kiến thức', sub: 'Thử tìm' })
})
