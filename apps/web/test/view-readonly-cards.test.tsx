import { render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { expect, test } from 'vitest'
import { RpcContext } from '../src/lib/rpc.ts'
import { ApprovalCard, type Approval } from '../src/shell/ApprovalCard.tsx'
import { SecretRequestCard, type SecretRequest } from '../src/shell/SecretRequestCard.tsx'
import { ThreadAccess } from '../src/shell/ThreadAccess.tsx'
import { fakeRpc } from './fake-rpc.ts'

const view = { readOnly: true, personName: 'Lan', canControl: true }
const mount = (f: ReturnType<typeof fakeRpc>, ui: ReactNode) =>
  render(<QueryClientProvider client={new QueryClient()}><RpcContext.Provider value={f.rpc}>{ui}</RpcContext.Provider></QueryClientProvider>)

const approval: Approval = { kind: 'approval', id: 'a1', botId: 'b1', computerId: 'pc1', spaceId: 's1', computerName: 'Máy kho', ask: { kind: 'command', command: 'ls -la', cwd: '/tmp' }, state: 'waiting', since: new Date().toISOString() }
const secret: SecretRequest = { kind: 'secret-request', id: 'k1', botId: 'b1', name: 'KHO_KEY', secretKind: 'api_key' as never, origins: [], fields: [], reason: 'Gọi API kho', state: 'waiting', since: new Date().toISOString() }
const withDevice = () => {
  const f = fakeRpc()
  ;(f.rpc as any).computer.devices = async () => ({ devices: [{ id: 'pc1', canManage: true }] })
  return f
}

test('xem thread của Lan với canControl: thẻ lệnh máy ngoài vẫn chỉ đọc, dù người xem quản lý được máy', async () => {
  const f = withDevice()
  mount(f, <ThreadAccess.Provider value={view}><ApprovalCard card={approval} botName="Aris" /></ThreadAccess.Provider>)
  expect(await screen.findByText(/Chờ chủ máy duyệt/)).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Cho phép một lần' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Từ chối' })).toBeNull()
})

test('đối chứng: ngoài chế độ xem, người quản lý máy thì duyệt được thẻ lệnh máy ngoài', async () => {
  mount(withDevice(), <ApprovalCard card={approval} botName="Aris" />)
  expect(await screen.findByRole('button', { name: 'Cho phép một lần' })).toBeTruthy()
})

test('xem thread của Lan với canControl: thẻ xin bí mật vẫn nhập được với người quản lý bot', async () => {
  mount(fakeRpc(), <ThreadAccess.Provider value={view}><SecretRequestCard card={secret} botName="Aris" botMascot="aris" /></ThreadAccess.Provider>)
  await waitFor(() => expect(screen.getByRole('button', { name: 'Gửi' })).toBeTruthy())
  expect(screen.getByRole('button', { name: 'Không cung cấp' })).toBeTruthy()
  expect(screen.queryByText(/Chờ chủ bot hoặc quản trị space cung cấp/)).toBeNull()
})
