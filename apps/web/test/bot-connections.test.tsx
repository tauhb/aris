import { screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { expect, test } from 'vitest'
import { BotConnections } from '../src/shell/BotConnections.tsx'
import { fakeRpc } from './fake-rpc.ts'
import { mountWith } from './render-rpc.tsx'

type Caps = NonNullable<NonNullable<Parameters<typeof fakeRpc>[0]>['botCaps']>
type View = NonNullable<Caps['conns']>
const base = { status: 'ok' as const, connectable: false }
const B2_VIEW: View = {
  canEdit: true, only: false,
  items: [
    { ...base, connectorId: 'cn-gmail', kind: 'google_gmail', label: 'Gmail', reason: 'assigned', account: 'lan@anphat.vn', ownerName: 'Lan', permissions: null },
    { ...base, connectorId: 'cn-cal', kind: 'google_calendar', label: 'Lịch Google', reason: 'person', account: 'lan@anphat.vn', ownerName: null, permissions: null },
    { ...base, connectorId: 'cn-drive', kind: 'composio_app', label: 'Google Drive', reason: 'company', account: 'ketoan@anphat.vn', ownerName: null, permissions: ['read'] },
    { ...base, connectorId: 'cn-hub', kind: 'composio_app', label: 'HubSpot', reason: 'blocked', account: null, ownerName: null, permissions: null, status: null },
  ],
}
const CHOICES: NonNullable<Caps['connChoices']> = [
  { connectorId: 'cn-gmail', kind: 'google_gmail', label: 'Gmail', current: 'c-gm-mine', effectiveText: '', options: [
    { connectionId: 'c-gm-mine', kind: 'mine', account: 'lan@anphat.vn', permissions: null, scopeText: null },
    { connectionId: 'c-gm-co', kind: 'company', account: 'hotro@anphat.vn', permissions: ['read', 'write', 'send'], scopeText: 'Toàn công ty' }] },
  { connectorId: 'cn-cal', kind: 'google_calendar', label: 'Lịch Google', current: null, effectiveText: '', options: [
    { connectionId: 'c-cal-mine', kind: 'mine', account: 'lan@anphat.vn', permissions: null, scopeText: null },
    { connectionId: 'c-cal-co', kind: 'company', account: 'lich@anphat.vn', permissions: ['read', 'write'], scopeText: 'space Kế toán' }] },
]
const bot = { id: 'tin', name: 'Tín' }

test('B2: bốn dòng lý do đậm, Admin chặn mờ có khoá, câu thứ tự khi công tắc tắt', async () => {
  mountWith(fakeRpc({ botCaps: { conns: structuredClone(B2_VIEW) } }), <BotConnections bot={bot} readOnly={false} />)
  expect(await screen.findByText('Tín đang dùng, khi bạn nhắn')).toBeTruthy()
  expect(screen.getByText('Đang tắt: kết nối được gán trước, rồi kết nối của người đang nhắn, rồi kết nối chung của công ty.')).toBeTruthy()
  expect(screen.getByText('Được gán').tagName).toBe('B')
  expect(screen.getByText('Gmail của Lan · lan@anphat.vn')).toBeTruthy()
  expect(screen.getByText('Của người đang nhắn')).toBeTruthy()
  expect(screen.getByText('Dùng chung của công ty')).toBeTruthy()
  expect(screen.getByText('ketoan@anphat.vn · chỉ đọc')).toBeTruthy()
  const hub = screen.getByText('HubSpot').closest('.kn-row') as HTMLElement
  expect(hub.className).toContain('is-off')
  expect(within(hub).getByText('Admin chặn')).toBeTruthy()
  expect(within(hub).queryByRole('button')).toBeNull()
})

test('B2b: chọn Dùng chung cho Lịch Google, Không gán cho Gmail → "Đổi: …", Lưu gọi setConnections một lần; app bị chặn không có', async () => {
  const f = fakeRpc({ botCaps: { conns: structuredClone(B2_VIEW), connChoices: structuredClone(CHOICES) } })
  mountWith(f, <BotConnections bot={bot} readOnly={false} />)
  await userEvent.click(await screen.findByRole('button', { name: 'Gán kết nối' }))
  const dlg = await screen.findByRole('dialog', { name: 'Gán kết nối cho Tín' })
  const gmail = await within(dlg).findByRole('group', { name: 'Gmail' })
  expect(within(gmail).getByText('Đang gán')).toBeTruthy()
  expect(within(dlg).queryByText('HubSpot')).toBeNull()
  expect(within(dlg).getByText(/Kết nối được gán thắng tài khoản của người đang nhắn\./)).toBeTruthy()
  expect(within(dlg).getByText(/Ai nhắn Tín cũng dùng kết nối được gán\./)).toBeTruthy()
  expect(within(dlg).getByText('Đang dùng')).toBeTruthy()
  await userEvent.click(within(within(dlg).getByRole('group', { name: 'Lịch Google' })).getByRole('radio', { name: /Dùng chung/ }))
  await userEvent.click(within(gmail).getByRole('radio', { name: /Không gán/ }))
  expect(within(dlg).getByText('Đổi: Gmail → Không gán; Lịch Google → Dùng chung')).toBeTruthy()
  await userEvent.click(within(dlg).getByRole('button', { name: 'Lưu' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(f.calls.filter(([k]) => k === 'botCaps.setConnections')).toEqual([['botCaps.setConnections', { botId: 'tin', picks: [{ connectorId: 'cn-gmail', connectionId: null }, { connectorId: 'cn-cal', connectionId: 'c-cal-co' }] }]])
})

test('Gỡ kết nối được gán gọi setConnections với Không gán', async () => {
  const f = fakeRpc({ botCaps: { conns: structuredClone(B2_VIEW), connChoices: structuredClone(CHOICES) } })
  mountWith(f, <BotConnections bot={bot} readOnly={false} />)
  await userEvent.click(await screen.findByRole('button', { name: 'Gỡ Gmail' }))
  await waitFor(() => expect(screen.getByText('Bạn chưa nối')).toBeTruthy())
  expect(f.calls.filter(([k]) => k === 'botCaps.setConnections')).toEqual([['botCaps.setConnections', { botId: 'tin', picks: [{ connectorId: 'cn-gmail', connectionId: null }] }]])
})

test('Công tắc kết nối gọi setConnectionsOnly', async () => {
  const f = fakeRpc({ botCaps: { conns: structuredClone(B2_VIEW) } })
  mountWith(f, <BotConnections bot={bot} readOnly={false} />)
  await userEvent.click(await screen.findByRole('switch', { name: 'Chỉ dùng kết nối được gán' }))
  await waitFor(() => expect(screen.getByText('Đang bật: Tín chỉ dùng kết nối được gán.')).toBeTruthy())
  expect(f.calls.filter(([k]) => k === 'botCaps.setConnectionsOnly')).toEqual([['botCaps.setConnectionsOnly', { botId: 'tin', on: true }]])
})

test('quyền Đọc và Gửi (không Ghi) hiện đúng "đọc, gửi", không nói có quyền ghi', async () => {
  const view = structuredClone(B2_VIEW)
  view.items[2]!.permissions = ['read', 'send']
  mountWith(fakeRpc({ botCaps: { conns: view } }), <BotConnections bot={bot} readOnly={false} />)
  expect(await screen.findByText('ketoan@anphat.vn · đọc, gửi')).toBeTruthy()
  expect(screen.queryByText(/ghi, gửi/)).toBeNull()
})

test('nguồn API không cần đăng nhập: lý do đậm "Không cần đăng nhập", không có nút nào trong dòng', async () => {
  const view: View = { canEdit: true, only: false, items: [{ ...base, connectorId: 'cn-tg', kind: 'openapi', label: 'Tỷ giá ngoại tệ', reason: 'open', account: null, ownerName: null, permissions: null, status: null }] }
  mountWith(fakeRpc({ botCaps: { conns: view } }), <BotConnections bot={bot} readOnly={false} />)
  expect((await screen.findByText('Không cần đăng nhập')).tagName).toBe('B')
  const row = screen.getByText('Tỷ giá ngoại tệ').closest('.kn-row') as HTMLElement
  expect(within(row).queryAllByRole('button')).toHaveLength(0)
})
