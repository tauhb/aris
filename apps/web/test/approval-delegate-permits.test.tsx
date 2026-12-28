// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, test } from 'vitest'
import { RoutinePermits } from '../src/routines/RoutinePermits.tsx'
import { ApprovalDelegate } from '../src/settings/ApprovalDelegate.tsx'
import { fakeRpc } from './fake-rpc.ts'
import { mountWith } from './render-rpc.tsx'

afterEach(cleanup)
const input = (f: ReturnType<typeof fakeRpc>, path: string) => f.calls.find((c) => c[0] === path)?.[1]

describe('người duyệt thay', () => {
  const rpc = () => {
    const f = fakeRpc()
    f.rpc.approvals.delegate.get = async () => ({ delegate: null, members: [{ id: 'u2', name: 'Bảo' }] })
    return f
  }
  test('mặc định: quá 4 giờ bật, việc quan trọng tắt; chọn người thì báo họ đọc được gì; ngày thiếu thì không lưu', async () => {
    const f = mountWith(rpc(), <ApprovalDelegate spaceId="s1" />)
    await waitFor(() => expect(screen.getByLabelText('Người duyệt thay')).toBeTruthy())
    expect(screen.queryByText(/đọc được tóm tắt/)).toBeNull()
    fireEvent.change(screen.getByLabelText('Người duyệt thay'), { target: { value: 'u2' } })
    expect(screen.getByText('Bảo sẽ đọc được tóm tắt trên thẻ, kể cả thẻ từ chat riêng của bạn.')).toBeTruthy()
    expect((screen.getByLabelText(/quá 4 giờ/) as HTMLInputElement).checked).toBe(true)
    expect((screen.getByLabelText(/việc quan trọng/) as HTMLInputElement).checked).toBe(false)
    const save = screen.getByRole('button', { name: 'Lưu người duyệt thay' }) as HTMLButtonElement
    fireEvent.change(screen.getByLabelText(/từ ngày/), { target: { value: '2027-01-02' } })
    expect(save.disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('đến ngày'), { target: { value: '2027-01-05' } })
    fireEvent.click(save)
    await waitFor(() => expect(input(f, 'approvals.delegate.set')).toMatchObject({ toUserId: 'u2', awayFrom: '2027-01-02', awayUntil: '2027-01-05', onReminder: true, includeCritical: false }))
  })
})

describe('quyền đã duyệt trước', () => {
  const item = (id: string, suspended: boolean) => ({ id, tool: 'shell', label: `lệnh ${id}`, createdByName: 'Bảo', createdAt: new Date(), suspended, lastUsedAt: null, canRemove: true, canReapprove: true })
  test('quyền ngưng: xem danh sách rồi mới xác nhận, gửi epoch đã xem', async () => {
    const f = fakeRpc()
    f.rpc.routines.permits.list = async () => ({ epoch: 3, canManage: true, items: [item('a', true), item('b', true)] })
    mountWith(f, <RoutinePermits routineId="r1" />)
    await waitFor(() => expect(screen.getByText(/các quyền này tạm ngưng/)).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Duyệt lại 2 quyền' }))
    expect(screen.getByText(/lệnh a; lệnh b/)).toBeTruthy()
    expect(input(f, 'routines.permits.reapprove')).toBeUndefined()
    fireEvent.click(screen.getByRole('button', { name: 'Xác nhận duyệt lại' }))
    await waitFor(() => expect(input(f, 'routines.permits.reapprove')).toEqual({ routineId: 'r1', epoch: 3, ids: ['a', 'b'] }))
    fireEvent.click(screen.getByRole('button', { name: 'Gỡ quyền lệnh a' }))
    await waitFor(() => expect(input(f, 'routines.permits.remove')).toEqual({ id: 'a' }))
  })
})
