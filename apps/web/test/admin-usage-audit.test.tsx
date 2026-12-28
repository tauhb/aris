import { screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { expect, test } from 'vitest'
import { AuditLog } from '../src/admin/AuditLog.tsx'
import { PeopleUsage } from '../src/admin/PeopleUsage.tsx'
import { fakeRpc } from './fake-rpc.ts'
import { ADMIN_DATA, mountWith } from './admin-helpers.tsx'

test('B5f: dòng tổng cộng đúng, câu cách quy lượt, cột chi phí theo đơn vị công ty; đổi tháng gọi lại usage', async () => {
  const f = fakeRpc({
    role: 'owner',
    admin: {
      ...structuredClone(ADMIN_DATA),
      usage: {
        totals: { turns: 3412, tokens: 18_600_000, people: 2, costUsd: 30 }, money: { currency: 'VND', vndPerUsd: 25_500 },
        rows: [
          { userId: 'u-thao', name: 'Thảo', departments: ['Kinh doanh'], bots: [{ id: 'b1', name: 'Bảo', mascot: 'tron' }], turns: 688, tokens: 3_700_000, costUsd: 10 },
          { userId: 'u-lan', name: 'Lan', departments: ['Kế toán'], bots: [{ id: 'b2', name: 'Tín', mascot: 'tron' }, { id: 'b3', name: 'Mai', mascot: 'tron' }], turns: 1241, tokens: 4_900_000, costUsd: 20 },
        ],
      },
    } as never,
  })
  mountWith(f, <PeopleUsage />)
  expect(await screen.findByText('Cả công ty · 2 người')).toBeTruthy()
  const rows = screen.getAllByRole('row')
  expect(within(rows[1]!).getByText('Lan')).toBeTruthy() // token nhiều nhất lên đầu
  const total = screen.getByText('Cả công ty · 2 người').closest('tr')!
  expect(within(total).getByText('3.412')).toBeTruthy()
  expect(within(total).getByText('18,6 triệu')).toBeTruthy()
  expect(within(total).getByText('3 bot')).toBeTruthy()
  expect(screen.getByText('Lượt tính cho người nhắn bot; lượt lịch việc và lượt không có người tính cho chủ bot. Số trước 09/11/2026 tính cho chủ bot.')).toBeTruthy()
  expect(screen.getByRole('columnheader', { name: 'Chi phí' })).toBeTruthy()
  expect(within(rows[1]!).getByText('510.000 đ')).toBeTruthy()
  expect(within(total).getByText('765.000 đ')).toBeTruthy()
  expect(screen.getByRole('combobox', { name: 'Tháng' }).querySelectorAll('option')).toHaveLength(12)
  const second = (screen.getByRole('combobox', { name: 'Tháng' }).querySelectorAll('option')[1] as HTMLOptionElement).value
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Tháng' }), second)
  await waitFor(() => expect(f.calls).toContainEqual(['admin.usage', { month: second }]))
})

const at = (iso: string) => new Date(iso)
const today = new Date(); today.setHours(10, 31, 0, 0)
const yest = new Date(today.getTime() - 86_400_000)
const old = new Date(today.getTime() - 3 * 86_400_000)

test('B5g: nhóm theo ngày, câu thao tác có đối tượng đậm, lọc theo người gọi lại audit', async () => {
  const items = [
    { id: 'a1', at: today, actorName: 'Minh', action: 'bot.transfer', targetKind: 'bot', targetName: 'Bảo' },
    { id: 'a2', at: yest, actorName: 'Hùng', action: 'skill.promote', targetKind: 'skill', targetName: 'bao-cao-cong-no' },
    { id: 'a3', at: old, actorName: 'Minh', action: 'member.role', targetKind: 'member', targetName: 'Hùng' },
  ]
  const f = fakeRpc({ role: 'owner', admin: { ...structuredClone(ADMIN_DATA), audit: items } as never })
  mountWith(f, <AuditLog />)
  expect(await screen.findByText('Hôm nay')).toBeTruthy()
  expect(screen.getByText('Hôm qua')).toBeTruthy()
  expect(screen.getByText(/^\d\d\/\d\d\/\d{4}$/)).toBeTruthy()
  const li = screen.getByText('Bảo').closest('li')!
  expect(li.textContent).toContain('10:31')
  expect(li.querySelector('b')?.textContent).toBe('Bảo')
  expect(li.textContent).toContain('chuyển chủ bot Bảo')
  expect(screen.getByText('bao-cao-cong-no').closest('.adm-sent')!.textContent).toBe('nâng skill bao-cao-cong-no lên công ty')
  expect(li.textContent).toContain('Bot')
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Người làm' }), 'u1')
  await waitFor(() => expect(f.calls.filter(([n, i]) => n === 'admin.audit' && (i as { actorId?: string }).actorId === 'u1').length).toBeGreaterThan(0))
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Thao tác' }), 'member.role')
  await waitFor(() => expect(f.calls).toContainEqual(['admin.audit', expect.objectContaining({ action: 'member.role', actorId: 'u1' })]))
})

test('B5g: Tải thêm khi có next gọi audit với before', async () => {
  const items = Array.from({ length: 3 }, (_, i) => ({ id: `x${i}`, at: at('2026-11-07T10:00:00'), actorName: 'Minh', action: 'org.search', targetKind: 'org', targetName: '' }))
  const f = fakeRpc({ role: 'owner', admin: { ...structuredClone(ADMIN_DATA), audit: items } as never })
  const rpcAudit = f.rpc.admin.audit
  f.rpc.admin.audit = (async (i: Parameters<typeof rpcAudit>[0]) => { const r = await rpcAudit({ ...i, limit: 2 }); return r }) as never
  mountWith(f, <AuditLog />)
  expect((await screen.findAllByText('đổi tìm kiếm web')).length).toBe(2)
  await userEvent.click(screen.getByRole('button', { name: 'Tải thêm' }))
  await waitFor(() => expect(screen.getAllByText('đổi tìm kiếm web').length).toBe(3))
  expect(f.calls).toContainEqual(['admin.audit', expect.objectContaining({ before: 'x1' })])
  expect(screen.queryByRole('button', { name: 'Tải thêm' })).toBeNull()
})

test('Usage và Nhật ký đang tải thì ghi Đang tải…, không hiện câu trống', () => {
  mountWith(fakeRpc({ role: 'owner', admin: ADMIN_DATA }), <><PeopleUsage /><AuditLog /></>)
  expect(screen.getAllByText('Đang tải…')).toHaveLength(2)
  expect(screen.queryByText('Tháng này chưa có lượt nào.')).toBeNull()
  expect(screen.queryByText('Chưa có thao tác nào khớp.')).toBeNull()
})
