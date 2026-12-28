import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { RpcContext } from '../src/lib/rpc.ts'
import { MonthCard } from '../src/settings/usage/MonthCard.tsx'
import { Usage } from '../src/settings/Usage.tsx'
import { fakeRpc } from './fake-rpc.ts'

const wrap = (f: ReturnType<typeof fakeRpc>, ui: React.ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RpcContext.Provider value={f.rpc}>{ui}</RpcContext.Provider></QueryClientProvider>)
const vnd = { currency: 'VND' as const, vndPerUsd: 25_500 }

describe('thẻ Tháng này', () => {
  it('chi phí của mình và các thanh trần, màu theo mốc', async () => {
    wrap(fakeRpc({ usageMonth: { month: '2026-11', spentUsd: 410_000 / 25_500, resetsAt: '2026-12-01', money: vnd, limits: [
      { scope: 'user', scopeId: 'u1', name: 'Hoàng Bá Tầu', spentUsd: 16.0784, limitUsd: 19.6078, share: 0.82, kind: 'default' },
      { scope: 'department', scopeId: 'd1', name: 'Phòng Kinh doanh', spentUsd: 196.549, limitUsd: 196.0784, share: 1 },
      { scope: 'org', scopeId: 'o1', name: 'Công ty', spentUsd: 480, limitUsd: 1176.47, share: 0.41 },
    ] } }), <MonthCard />)
    expect(await screen.findByText('410.000 đ')).toBeTruthy()
    expect(screen.getByText('Trần của anh')).toBeTruthy()
    expect(screen.getByText(/mức chung/)).toBeTruthy()
    expect(screen.getByText('Phòng Kinh doanh')).toBeTruthy()
    expect(screen.getByRole('progressbar', { name: 'Phòng Kinh doanh' }).getAttribute('data-level')).toBe('critical')
    expect(screen.getByRole('progressbar', { name: 'Trần của anh' }).getAttribute('data-level')).toBe('warning')
    expect(screen.getByRole('progressbar', { name: 'Công ty' }).getAttribute('data-level')).toBe('ok')
  })
  it('không có trần nào thì chỉ hiện chi phí', async () => {
    wrap(fakeRpc({ usageMonth: { month: '2026-11', spentUsd: 1.5, resetsAt: '2026-12-01', money: { currency: 'USD', vndPerUsd: null }, limits: [] } }), <MonthCard />)
    expect(await screen.findByText('1,50 USD')).toBeTruthy()
    expect(screen.queryByRole('progressbar')).toBeNull()
  })
})

describe('Usage có chi phí', () => {
  it('chỉ số Chi phí mặc định, cột Chi phí, nhãn trong gói và chưa có giá', async () => {
    wrap(fakeRpc(), <Usage />)
    expect(await screen.findByRole('tab', { name: /Chi phí/, selected: true })).toBeTruthy()
    expect(screen.getByRole('columnheader', { name: 'Chi phí' })).toBeTruthy()
    expect(screen.getByText('trong gói')).toBeTruthy()
    expect(screen.getByText('chưa có giá')).toBeTruthy()
  })
  it('admin thấy liên kết Thêm giá, bấm thì chuyển trang không tải lại', async () => {
    wrap(fakeRpc({ role: 'admin' }), <Usage />)
    const link = await screen.findByRole('link', { name: 'Thêm giá' })
    expect(link.getAttribute('href')).toBe('/admin/pricing')
    await userEvent.click(link)
    expect(window.location.pathname).toBe('/admin/pricing')
  })
  it('dòng chi tiết trên điện thoại có chi phí', async () => {
    wrap(fakeRpc(), <Usage />)
    await screen.findByText('trong gói')
    const lines = [...document.querySelectorAll('td.ug-mline')].map((x) => x.textContent ?? '')
    expect(lines.some((x) => x.startsWith('Chi phí 0,50 USD'))).toBe(true)
    expect(lines.some((x) => x.startsWith('Chi phí trong gói'))).toBe(true)
    expect(document.querySelector('td.cost')?.classList.contains('d')).toBe(true)
  })
  it('VND thiếu tỉ giá thì lùi về USD, không vỡ', async () => {
    const f = fakeRpc()
    wrap(fakeRpc({ usage: { ...(await f.rpc.usage.report({ grain: 'day', from: '2026-11-01', to: '2026-11-01' })), money: { currency: 'VND', vndPerUsd: null } } }), <Usage />)
    expect(await screen.findAllByText('0,50 USD')).toBeTruthy()
  })
  it('liên kết Thêm giá chỉ cho admin', async () => {
    wrap(fakeRpc({ role: 'member' }), <Usage />)
    await screen.findByText('chưa có giá')
    expect(screen.queryByRole('link', { name: 'Thêm giá' })).toBeNull()
  })
})
