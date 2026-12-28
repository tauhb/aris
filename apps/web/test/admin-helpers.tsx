import { render } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactElement } from 'react'
import { RpcContext } from '../src/lib/rpc.ts'
import type { fakeRpc } from './fake-rpc.ts'

type Fake = ReturnType<typeof fakeRpc>

export function mountWith(f: Fake, ui: ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={qc}><RpcContext.Provider value={f.rpc}>{ui}</RpcContext.Provider></QueryClientProvider>)
}

const at = (iso: string) => new Date(iso)
export const ADMIN_DATA = {
  overview: {
    month: { tokens: 4_820_000, turns: 900, costUsd: 0 }, members: 3, bots: 7, orgSkills: 1, sharedConnections: 2,
    todo: { pendingSkills: 1, blockedStillConnected: [{ appKey: 'slack', label: 'Slack', count: 3 }], sharedNeedsReauth: 1, pendingInstalls: 1, personalInstalls: 0 },
    recent: [{ id: 'a1', at: at('2026-11-07T10:02:00'), actorName: 'Minh', action: 'skill.reject', targetKind: 'skill', targetName: 'tom-tat-hop-dong' }],
    byPerson: [{ userId: 'u-lan', name: 'Lan', tokens: 1_186_000, costUsd: 0 }, { userId: 'u-thao', name: 'Thảo', tokens: 902_000, costUsd: 0 }],
    departments: [{ id: 'd1', name: 'Kế toán', members: 2, bots: 3 }, { id: 'd2', name: 'Kinh doanh', members: 1, bots: 1 }],
  },
  members: [
    { userId: 'u1', name: 'Minh', email: 'minh@anphat.vn', role: 'owner' as const, departmentIds: ['d1'], bots: 2, joinedAt: at('2026-03-02T00:00:00') },
    { userId: 'u-lan', name: 'Lan', email: 'lan@anphat.vn', role: 'member' as const, departmentIds: ['d1'], bots: 4, joinedAt: at('2026-03-10T00:00:00') },
    { userId: 'u-thao', name: 'Thảo', email: 'thao@anphat.vn', role: 'member' as const, departmentIds: [], bots: 3, joinedAt: at('2026-03-15T00:00:00') },
  ],
  departments: [{ id: 'd1', name: 'Kế toán', members: 2 }, { id: 'd2', name: 'Kinh doanh', members: 1 }],
  skills: {
    org: [{ id: 'ks1', name: 'doi-soat-hoa-don', description: 'Đối soát hoá đơn', mandatory: true, disabled: false, scope: { all: true, spaceIds: [], departmentIds: [] }, scopeText: 'Toàn công ty', authorName: 'Hùng', updatedAt: at('2026-11-01T00:00:00'), bots: 3 }],
    pending: [{ requestId: 'r1', skillId: 'sk-vek', name: 'viet-email-khach', description: 'Soạn email trả lời khách', requesterId: 'u-lan', requesterName: 'Lan', createdAt: at('2026-11-08T00:00:00'), bots: [{ id: 'b-tin', name: 'Tín', mascot: 'tron' }] }],
  },
  read: { 'sk-vek': { id: 'sk-vek', name: 'viet-email-khach', description: 'Soạn email', body: 'Trả lời khách theo giọng An Phát.', ownerKind: 'user' as const, ownerName: 'Lan' }, ks1: { id: 'ks1', name: 'doi-soat-hoa-don', description: 'Đối soát', body: 'Đối soát từng dòng.', ownerKind: 'org' as const, ownerName: 'Công ty' } },
}
