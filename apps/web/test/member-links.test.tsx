import { render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, test } from 'vitest'
import type { ChannelDetailT } from '@aris/contracts'
import { RpcContext, type Rpc } from '../src/lib/rpc.ts'
import { MemberLinks } from '../src/settings/channels/MemberLinks.tsx'

const link = (externalUserId: string, name: string, email: string) => ({ externalUserId, userId: `u-${externalUserId}`, name, email, linkedAt: new Date('2026-11-29T00:00:00Z') })

test('M4: link nối bằng mã (email rỗng) hiện "Nối bằng mã", link Slack/Lark hiện email', () => {
  const d = { id: 'c1', canEdit: true, links: [link('555', 'Minh Trần', ''), link('U9', 'Lan', 'lan@x.vn')] } as unknown as ChannelDetailT
  render(<QueryClientProvider client={new QueryClient()}><RpcContext.Provider value={{} as unknown as Rpc}><MemberLinks d={d} onChanged={() => {}} /></RpcContext.Provider></QueryClientProvider>)
  const rows = document.querySelectorAll('.ch-link-row .who')
  expect([...rows].map((r) => r.querySelector('small')?.textContent)).toEqual(['Nối bằng mã', 'lan@x.vn'])
  expect(screen.getByText('Minh Trần')).toBeTruthy()
})
