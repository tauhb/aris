import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { RpcContext } from '../src/lib/rpc.ts'
import { navigate } from '../src/lib/route.ts'
import { Budget } from '../src/admin/Budget.tsx'
import { Prices } from '../src/admin/Prices.tsx'
import { fakeRpc } from './fake-rpc.ts'

const wrap = (f: ReturnType<typeof fakeRpc>, ui: React.ReactNode) => { render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RpcContext.Provider value={f.rpc}>{ui}</RpcContext.Provider></QueryClientProvider>); return f }
const vnd = { currency: 'VND' as const, vndPerUsd: 25_500 }
const overview = {
  money: vnd, org: { spentUsd: 480, limitUsd: 1176.4706 }, userDefault: 19.6078, nudge: true,
  people: [
    { userId: 'u9', name: 'Ngọc Anh', departments: ['Kinh doanh'], spentUsd: 80.39, limitUsd: 78.43, kind: 'own' as const, share: 1.03 },
    { userId: 'u1', name: 'Hoàng Bá Tầu', departments: ['Ban giám đốc', 'Kinh doanh'], spentUsd: 16.08, limitUsd: 19.6078, kind: 'default' as const, share: 0.82 },
    { userId: 'u3', name: 'Thu Hà', departments: ['Kế toán'], spentUsd: 152.9, limitUsd: null, kind: 'unlimited' as const, share: null },
  ],
  departments: [{ id: 'd1', name: 'Kinh doanh', members: 12, spentUsd: 196.55, limitUsd: 196.0784, share: 1 }],
  bots: [{ id: 'b1', name: 'Tín', ownerName: 'Hoàng Bá Tầu', spentUsd: 64.3, limitUsd: 78.43, share: 0.82 }],
}

describe('Quản trị → Ngân sách', () => {
  it('đơn vị, trần công ty nhập bằng đồng, dải nhắc, bảng người lọc gần trần', async () => {
    const f = wrap(fakeRpc({ budgetOverview: overview }), <Budget />)
    expect(await screen.findByRole('radio', { name: 'VND', checked: true })).toBeTruthy()
    expect(screen.getByText(/Chưa đặt trần chi tiêu/)).toBeTruthy()
    const org = screen.getByLabelText('Trần công ty mỗi tháng') as HTMLInputElement
    expect(org.value).toBe('30.000.000')
    fireEvent.change(org, { target: { value: '40.000.000' } }); fireEvent.blur(org)
    await waitFor(() => expect(f.calls).toContainEqual(['admin.budget.set', { scope: 'org', amount: 40_000_000 }]))
    fireEvent.click(screen.getByRole('tab', { name: 'Người' }))
    fireEvent.click(screen.getByLabelText('Chỉ gần trần (≥ 80%)'))
    const table = screen.getByRole('table', { name: 'Người' })
    expect(within(table).getByText('Ngọc Anh')).toBeTruthy()
    expect(within(table).queryByText('Thu Hà')).toBeNull()
    expect(within(table).getByText('103%')).toBeTruthy()
  })
  it('để trống trần người thì xoá mức riêng', async () => {
    const f = wrap(fakeRpc({ budgetOverview: overview }), <Budget />)
    fireEvent.click(await screen.findByRole('tab', { name: 'Người' }))
    const i = screen.getByLabelText('Trần của Ngọc Anh') as HTMLInputElement
    fireEvent.change(i, { target: { value: '' } }); fireEvent.blur(i)
    await waitFor(() => expect(f.calls).toContainEqual(['admin.budget.set', { scope: 'user', scopeId: 'u9', amount: null }]))
  })
  it('USD đọc dấu thập phân đúng; VND chấm là ngăn nghìn; sai thì trả về ô cũ', async () => {
    const f = wrap(fakeRpc({ budgetOverview: { ...overview, money: { currency: 'USD', vndPerUsd: null } } }), <Budget />)
    const org = (await screen.findByLabelText('Trần công ty mỗi tháng')) as HTMLInputElement
    fireEvent.change(org, { target: { value: '12.5' } }); fireEvent.blur(org)
    await waitFor(() => expect(f.calls).toContainEqual(['admin.budget.set', { scope: 'org', amount: 12.5 }]))
    fireEvent.change(org, { target: { value: '12,5' } }); fireEvent.blur(org)
    await waitFor(() => expect(f.calls.filter((c) => c[0] === 'admin.budget.set' && (c[1] as { amount: number }).amount === 12.5)).toHaveLength(2))
    const before = f.calls.length
    fireEvent.change(org, { target: { value: 'abc' } }); fireEvent.blur(org)
    expect(org.value).toBe('1.176,47')
    expect(f.calls.length).toBe(before)
  })
  it('chọn VND khi chưa có tỉ giá thì nhắc nhập tỉ giá', async () => {
    wrap(fakeRpc({ budgetOverview: { ...overview, money: { currency: 'USD', vndPerUsd: null } } }), <Budget />)
    fireEvent.click(await screen.findByRole('radio', { name: 'VND' }))
    expect(screen.getByText('Nhập tỉ giá để dùng VND')).toBeTruthy()
    expect(document.activeElement).toBe(screen.getByLabelText('Tỉ giá đồng mỗi USD'))
  })
  it('VND mà thiếu tỉ giá thì lùi về USD, không vỡ màn', async () => {
    wrap(fakeRpc({ budgetOverview: { ...overview, money: { currency: 'VND', vndPerUsd: null } } }), <Budget />)
    expect(await screen.findByText(/480,00 USD/)).toBeTruthy()
  })
})

describe('Quản trị → Bảng giá', () => {
  it('chưa có giá lên đầu, lưu giá, về giá có sẵn, thêm model', async () => {
    const f = wrap(fakeRpc({ priceList: { asOf: '2026-11-25', voice: [], rows: [
      { model: 'qwen3-32b-local', credentialId: null, credentialLabel: 'Máy chủ nội bộ', input: null, output: null, cacheRead: null, cacheWrite: null, source: 'none', calls90d: 105 },
      { model: 'gpt-5-mini', credentialId: 'cO', credentialLabel: 'OpenAI công ty', input: 0.2, output: 1.6, cacheRead: 0.02, cacheWrite: 0.2, source: 'company', calls90d: 40 },
    ] } }), <Prices />)
    expect(await screen.findByText('chưa có giá')).toBeTruthy()
    expect(screen.getByText('công ty sửa')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Giá vào qwen3-32b-local'), { target: { value: '0' } })
    fireEvent.change(screen.getByLabelText('Giá ra qwen3-32b-local'), { target: { value: '0' } })
    fireEvent.click(screen.getAllByRole('button', { name: 'Lưu' })[0]!)
    await waitFor(() => expect(f.calls).toContainEqual(['admin.prices.set', { model: 'qwen3-32b-local', credentialId: null, input: 0, output: 0, cacheRead: null, cacheWrite: null }]))
    fireEvent.click(screen.getByRole('button', { name: 'Về giá có sẵn' }))
    await waitFor(() => expect(f.calls).toContainEqual(['admin.prices.reset', { model: 'gpt-5-mini', credentialId: 'cO' }]))
  })
  it('link thông báo "chưa có giá" (?missing=1&tab=voice) mở sẵn bộ lọc chưa có giá và tab giọng nói', async () => {
    window.history.pushState({}, '', '/admin/pricing?missing=1&tab=voice')
    try {
      wrap(fakeRpc({ priceList: { asOf: '2026-11-25', voice: [{ kind: 'fpt', perThousandChars: null, perMinute: null, source: 'none' }], rows: [
        { model: 'gpt-5-mini', credentialId: null, credentialLabel: null, input: 0.2, output: 1.6, cacheRead: 0.02, cacheWrite: 0.2, source: 'builtin', calls90d: 4 },
      ] } }), <Prices />)
      expect((await screen.findByRole('checkbox', { name: /Chỉ chưa có giá/ }) as HTMLInputElement).checked).toBe(true)
      expect(screen.getByRole('tab', { name: 'Giọng nói' }).getAttribute('aria-selected')).toBe('true')
      expect(screen.getByText('FPT.AI')).toBeTruthy()
    } finally { window.history.pushState({}, '', '/') }
  })
  it('đang mở Bảng giá rồi mới bấm link thông báo: đổi query thì bật bộ lọc và tab giọng nói', async () => {
    window.history.pushState({}, '', '/admin/pricing')
    try {
      wrap(fakeRpc({ priceList: { asOf: '2026-11-25', voice: [{ kind: 'fpt', perThousandChars: null, perMinute: null, source: 'none' }], rows: [] } }), <Prices />)
      const box = await screen.findByRole('checkbox', { name: /Chỉ chưa có giá/ }) as HTMLInputElement
      expect(box.checked).toBe(false)
      expect(screen.getByRole('tab', { name: 'Giọng nói' }).getAttribute('aria-selected')).toBe('false')
      act(() => navigate('/admin/pricing?missing=1&tab=voice'))
      expect(box.checked).toBe(true)
      expect(screen.getByRole('tab', { name: 'Giọng nói' }).getAttribute('aria-selected')).toBe('true')
      act(() => navigate('/admin/pricing'))
      expect(box.checked).toBe(false)
    } finally { window.history.pushState({}, '', '/') }
  })
  it('sửa một ô không làm hỏng giá 3 số lẻ ở ô khác', async () => {
    const f = wrap(fakeRpc({ priceList: { asOf: '2026-11-25', voice: [], rows: [
      { model: 'm1', credentialId: null, credentialLabel: null, input: 1.5, output: 3, cacheRead: 0.075, cacheWrite: 0.125, source: 'company', calls90d: 1 },
    ] } }), <Prices />)
    fireEvent.change(await screen.findByLabelText('Giá ra m1'), { target: { value: '3,5' } })
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }))
    await waitFor(() => expect(f.calls).toContainEqual(['admin.prices.set', { model: 'm1', credentialId: null, input: 1.5, output: 3.5, cacheRead: 0.075, cacheWrite: 0.125 }]))
  })
  it('thêm model và tab giọng nói', async () => {
    const f = wrap(fakeRpc({ priceList: { asOf: '2026-11-25', rows: [], voice: [{ kind: 'openai-tts', perThousandChars: 0.015, perMinute: null, source: 'builtin' }] } }), <Prices />)
    fireEvent.click(await screen.findByRole('button', { name: 'Thêm model' }))
    const add = screen.getByRole('region', { name: 'Thêm model' })
    const [name, inp, out] = within(add).getAllByRole('textbox') as HTMLInputElement[]
    fireEvent.change(name!, { target: { value: 'my-model' } }); fireEvent.change(inp!, { target: { value: '1,5' } }); fireEvent.change(out!, { target: { value: '0' } })
    fireEvent.click(within(add).getByRole('button', { name: 'Lưu giá' }))
    await waitFor(() => expect(f.calls).toContainEqual(['admin.prices.set', { model: 'my-model', credentialId: null, input: 1.5, output: 0, cacheRead: null, cacheWrite: null }]))
    fireEvent.click(screen.getByRole('tab', { name: 'Giọng nói' }))
    expect(screen.getByText('openai-tts')).toBeTruthy()
  })
  it('tab giọng nói sửa được: thêm giá cho FPT (chưa có giá), sửa giá OpenAI, về giá có sẵn', async () => {
    const f = wrap(fakeRpc({ priceList: { asOf: '2026-11-25', rows: [], voice: [
      { kind: 'openai', perThousandChars: 0.015, perMinute: 0.006, source: 'builtin' },
      { kind: 'fpt', perThousandChars: null, perMinute: null, source: 'none' },
      { kind: 'elevenlabs', perThousandChars: 0.1, perMinute: 0.004, source: 'company' },
    ] } }), <Prices />)
    fireEvent.click(await screen.findByRole('tab', { name: 'Giọng nói' }))
    expect(screen.getByText('FPT.AI')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('USD / 1.000 ký tự FPT.AI'), { target: { value: '0,02' } })
    fireEvent.change(screen.getByLabelText('USD / phút FPT.AI'), { target: { value: '0.01' } })
    fireEvent.click(within(screen.getByText('FPT.AI').closest('tr')!).getByRole('button', { name: 'Lưu' }))
    await waitFor(() => expect(f.calls).toContainEqual(['admin.prices.set', { model: 'fpt', credentialId: null, perThousandChars: 0.02, perMinute: 0.01 }]))
    fireEvent.change(screen.getByLabelText('USD / phút OpenAI'), { target: { value: '0,003' } })
    fireEvent.click(within(screen.getByText('OpenAI').closest('tr')!).getByRole('button', { name: 'Lưu' }))
    await waitFor(() => expect(f.calls).toContainEqual(['admin.prices.set', { model: 'openai', credentialId: null, perThousandChars: 0.015, perMinute: 0.003 }]))
    fireEvent.click(within(screen.getByText('ElevenLabs').closest('tr')!).getByRole('button', { name: 'Về giá có sẵn' }))
    await waitFor(() => expect(f.calls).toContainEqual(['admin.prices.reset', { model: 'elevenlabs', credentialId: null }]))
  })
})

import { parseDecimal, parseMoneyInput } from '../src/lib/money.ts'
describe('parseMoneyInput', () => {
  it('USD và VND', () => {
    const u = (t: string) => parseMoneyInput(t, 'USD')
    expect([u('12.5'), u('12,5'), u('1,234.5'), u('1.234,5'), u('1234'), u('')]).toEqual([12.5, 12.5, 1234.5, 1234.5, 1234, null])
    expect([u('0'), u('-3'), u('x')].every(Number.isNaN)).toBe(true)
    expect(parseMoneyInput('0', 'USD', { allowZero: true })).toBe(0)
    expect(parseMoneyInput('30.000.000', 'VND')).toBe(30_000_000)
    expect(parseMoneyInput('25.500,4', 'VND')).toBe(25_500)
  })
  it('parseDecimal và tỉ giá không làm tròn', () => {
    expect([parseDecimal('1,5'), parseDecimal('0.075'), parseDecimal(''), parseDecimal('0', { allowZero: true })]).toEqual([1.5, 0.075, null, 0])
    expect([parseDecimal('1.234,5'), parseDecimal('-1'), parseDecimal('0'), parseDecimal('.')].every(Number.isNaN)).toBe(true)
    expect(parseMoneyInput('25.500,5', 'VND', { rate: true })).toBe(25500.5)
    // Tỉ giá: dấu chấm cuối theo sau 1–2 chữ số là dấu thập phân; 3 chữ số vẫn là ngăn nghìn.
    expect(parseMoneyInput('25500.5', 'VND', { rate: true })).toBe(25500.5)
    expect(parseMoneyInput('25500.25', 'VND', { rate: true })).toBe(25500.25)
    expect(parseMoneyInput('25.500.5', 'VND', { rate: true })).toBe(25500.5)
    expect(parseMoneyInput('25.500', 'VND', { rate: true })).toBe(25500)
    // Ô trần (không phải tỉ giá) giữ quy tắc cũ: chấm là ngăn nghìn.
    expect(parseMoneyInput('25500.5', 'VND')).toBe(255005)
  })

  it.each([['department', 'Phòng ban', 'Kinh doanh'], ['bot', 'Bot', 'Tín'], ['user', 'Người', 'Ngọc Anh']] as const)('?scope=%s mở đúng bảng và đánh dấu dòng', async (scope, tab, name) => {
    const id = { department: 'd1', bot: 'b1', user: 'u9' }[scope]
    history.replaceState(null, '', `/admin/budget?scope=${scope}&id=${id}`)
    try {
      wrap(fakeRpc({ budgetOverview: overview }), <Budget />)
      expect((await screen.findByRole('tab', { name: tab })).getAttribute('aria-selected')).toBe('true')
      expect(screen.getByText(name).closest('tr')?.classList.contains('is-focus')).toBe(true)
    } finally { history.replaceState(null, '', '/') }
  })
})

it('Ngân sách và Bảng giá đang tải thì ghi Đang tải…', () => {
  wrap(fakeRpc({ budgetOverview: overview }), <><Budget /><Prices /></>)
  expect(screen.getAllByText('Đang tải…')).toHaveLength(2)
})
