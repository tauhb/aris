import { render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { expect, test } from 'vitest'
import { RpcContext, type Rpc } from '../src/lib/rpc.ts'
import { Account } from '../src/settings/Account.tsx'
import { Approvals } from '../src/settings/Approvals.tsx'
import { ApiKeys } from '../src/settings/ApiKeys.tsx'
import { Archived } from '../src/settings/Archived.tsx'
import { Channels } from '../src/settings/Channels.tsx'
import { Computers } from '../src/settings/Computers.tsx'
import { Connections } from '../src/settings/Connections.tsx'
import { Models } from '../src/settings/Models.tsx'
import { Plugins } from '../src/settings/PluginBlock.tsx'
import { Secrets } from '../src/settings/Secrets.tsx'
import { Spaces } from '../src/settings/Spaces.tsx'

/** Máy chủ không bao giờ trả lời: mọi mục đứng ở trạng thái đang tải. */
const hang: unknown = new Proxy(() => new Promise(() => {}), { get: (_t, k) => (k === 'then' ? undefined : hang) })
const mount = (ui: ReactNode) => render(<QueryClientProvider client={new QueryClient()}><RpcContext.Provider value={hang as Rpc}>{ui}</RpcContext.Provider></QueryClientProvider>)

test.each([
  ['Tài khoản', <Account />],
  ['Models', <Models onClose={() => {}} />],
  ['Kênh', <Channels />],
  ['Space', <Spaces />],
  ['Bí mật', <Secrets />],
  ['Khoá API', <ApiKeys />],
  ['Máy tính', <Computers />],
  ['Duyệt', <Approvals />],
  ['Đã lưu trữ', <Archived />],
  ['Kết nối', <Connections />],
  ['Plugin', <Plugins />],
])('%s đang tải: hiện dòng Đang tải, không báo trống', (_name, ui) => {
  mount(ui)
  expect(screen.getAllByText('Đang tải…').length).toBeGreaterThan(0)
  expect(screen.queryByText(/^(Chưa|Bạn chưa|Anh chưa|Space này chưa)/)).toBeNull()
})
