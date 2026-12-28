// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, test } from 'vitest'
import { ToolApprovalCard, type ToolApproval } from '../src/shell/ToolApprovalCard.tsx'
import { ThreadAccess } from '../src/shell/ThreadAccess.tsx'
import { fakeRpc } from './fake-rpc.ts'
import { mountWith } from './render-rpc.tsx'

afterEach(cleanup)

const req = (o: Partial<NonNullable<ToolApproval['request']>> = {}, c: Partial<ToolApproval> = {}): ToolApproval => ({
  kind: 'tool-approval', id: 'c1', botId: 'b1', tool: 'request_approval', summary: 'Chốt giá\n\n200 áo', source: 'mode', reason: null, state: 'waiting', since: new Date().toISOString(), noAlways: true,
  request: { title: 'Chốt giá', detail: '200 áo <b>x</b>', approvers: ['Bảo'], forwarded: false, ...o }, ...c,
})
const rpc = () => {
  const f = fakeRpc()
  Object.assign(f.rpc.approvals, { forward: async (i: unknown) => { f.calls.push(['approvals.forward', i]); return { ok: true as const } } })
  return f
}
const button = (name: string | RegExp) => screen.queryByRole('button', { name })
const names = () => screen.queryAllByRole('button').map((b) => b.textContent)

describe('thẻ xin duyệt', () => {
  test('chưa gửi: chỉ gửi hoặc từ chối; gửi xong báo đang chờ, không còn nút', async () => {
    const f = mountWith(rpc(), <ToolApprovalCard card={req()} botName="Lan" />)
    expect(names()).toEqual(['Gửi cho Bảo', 'Từ chối'])
    expect(screen.getByText(/không đọc được cuộc chat/)).toBeTruthy()
    expect(screen.getByText('200 áo <b>x</b>')).toBeTruthy()
    fireEvent.click(button('Gửi cho Bảo')!)
    await waitFor(() => expect(screen.getByText(/Đã gửi cho Bảo, đang chờ/)).toBeTruthy())
    expect(names()).toEqual([])
    expect(f.calls.map((c) => c[0])).toContain('approvals.forward')
  })

  test('người được xin ở Chờ bạn: duyệt kèm ghi chú', async () => {
    const f = mountWith(rpc(), <ToolApprovalCard card={req({ forwarded: true })} botName="Lan" listed={{ role: 'named', forName: null }} />)
    expect(names()).toEqual(['Duyệt', 'Từ chối'])
    fireEvent.change(screen.getByLabelText(/Ghi chú/), { target: { value: ' ok ' } })
    fireEvent.click(button('Duyệt')!)
    await waitFor(() => expect(f.calls.find((c) => c[0] === 'approvals.answer')?.[1]).toMatchObject({ decision: 'once', note: 'ok' }))
  })

  test('đã gửi, xem trong cuộc chat hay thread chỉ đọc: không có nút', () => {
    mountWith(rpc(), <ToolApprovalCard card={req({ forwarded: true })} botName="Lan" />)
    expect(names()).toEqual([])
    cleanup()
    mountWith(rpc(), <ThreadAccess.Provider value={{ readOnly: true, personName: 'An' }}><ToolApprovalCard card={req()} botName="Lan" /></ThreadAccess.Provider>)
    expect(names()).toEqual([])
  })
})

describe('người duyệt thay và quyền routine', () => {
  const write: ToolApproval = { kind: 'tool-approval', id: 'c2', botId: 'b1', tool: 'write_file', summary: 'bao-cao.md', source: 'mode', reason: null, state: 'waiting', since: new Date().toISOString() }

  test('duyệt thay: tên người giao, đúng hai nút, không xin quyền bot', () => {
    const f = mountWith(rpc(), <ToolApprovalCard card={write} botName="Lan" listed={{ role: 'delegate', forName: 'Minh Anh' }} />)
    expect(screen.getByText('Minh Anh')).toBeTruthy()
    expect(names()).toEqual(['Cho phép lần này', 'Từ chối'])
    expect(f.calls.map((c) => c[0])).not.toContain('approvals.get')
  })

  test('thẻ trong lượt routine: nút Luôn trong routine này nêu đủ người nhận', async () => {
    const f = mountWith(rpc(), <ToolApprovalCard card={{ ...write, routinePermit: { routineId: 'r', routineName: 'Sáng', label: 'Gmail · Gửi thư', recipients: ['a@x.vn', 'b@x.vn'] } }} botName="Lan" />)
    await waitFor(() => expect(button('Luôn trong routine này')).toBeTruthy())
    expect(screen.getByText('a@x.vn, b@x.vn')).toBeTruthy()
    fireEvent.click(button('Luôn trong routine này')!)
    await waitFor(() => expect(f.calls.find((c) => c[0] === 'approvals.answer')?.[1]).toMatchObject({ decision: 'routine' }))
  })
})
