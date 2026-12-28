import { screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { expect, test } from 'vitest'
import { BotSkills } from '../src/shell/BotSkills.tsx'
import { fakeRpc } from './fake-rpc.ts'
import { mountWith } from './render-rpc.tsx'

type View = NonNullable<NonNullable<NonNullable<Parameters<typeof fakeRpc>[0]>['botCaps']>['skills']>
type Skill = View['assigned'][number]
const sk = (id: string, name: string, over: Partial<Skill> = {}): Skill => ({ id, name, description: '', source: 'manual', ownerKind: 'org', reason: 'assigned', match: null, assigned: { byName: 'Lan', at: new Date(2026, 10, 6) }, scopeText: 'Phòng Kế toán', authorName: 'Lan', ...over })
const reconcile = sk('k-doi', 'doi-soat-hoa-don')
const report = sk('k-bao', 'bao-cao-cong-no', { ownerKind: 'user', source: 'bot', scopeText: 'Kế toán', assigned: { byName: null, at: new Date(2026, 10, 7) } })
const email = sk('k-mail', 'viet-email-khach', { ownerKind: 'user', scopeText: 'Tất cả space' })
const policy = sk('k-qd', 'quy-dinh-hoa-don', { reason: 'mandatory', assigned: null, scopeText: 'Toàn công ty' })
const shared = (i: number, over: Partial<Skill> = {}) => sk(`sh${i}`, `dung-chung-${i}`, { reason: 'org', assigned: null, match: { kind: 'department', name: 'Kế toán' }, ...over })
const hidden = Array.from({ length: 12 }, (_, i) => shared(i))
const B1_VIEW: View = {
  canEdit: true, only: true, spaceName: 'Kế toán', assigned: [reconcile, report, email, policy],
  effective: [reconcile, report, email, policy, ...Array.from({ length: 7 }, (_, i) => sk(`ofc${i}`, `office-${i}`, { reason: 'builtin', ownerKind: 'builtin', assigned: null }))],
  hidden, sharedCount: 12, builtinCount: 7,
}
const bot = { id: 'tin', name: 'Tín' }
const calls = (f: ReturnType<typeof fakeRpc>, k: string) => f.calls.filter(([n]) => n === k)

test('B1: công tắc bật, Được gán 3 · bắt buộc 1, nguồn đậm, bắt buộc không gỡ được, xem trước', async () => {
  const f = fakeRpc({ botCaps: { skills: B1_VIEW } })
  mountWith(f, <BotSkills bot={bot} readOnly={false} />)
  expect(await screen.findByText('Chỉ dùng skill được gán')).toBeTruthy()
  expect(screen.getByRole('switch', { name: 'Chỉ dùng skill được gán' }).getAttribute('aria-checked')).toBe('true')
  expect(screen.getByText('Đang bật: Tín chỉ dùng skill được gán, cộng skill bắt buộc và Bộ Office.')).toBeTruthy()
  expect(screen.getByText('Được gán 3 · bắt buộc 1')).toBeTruthy()
  const row = screen.getByText('doi-soat-hoa-don').closest('.bsk-row') as HTMLElement
  expect(within(row).getByText('Công ty').tagName).toBe('B')
  expect(within(row).getByRole('button', { name: 'Gỡ doi-soat-hoa-don' })).toBeTruthy()
  expect(within(screen.getByText('bao-cao-cong-no').closest('.bsk-row') as HTMLElement).getByText('Bot tạo').tagName).toBe('B')
  expect(within(screen.getByText('viet-email-khach').closest('.bsk-row') as HTMLElement).getByText('Của tôi').tagName).toBe('B')
  const must = screen.getByText('quy-dinh-hoa-don').closest('.bsk-row') as HTMLElement
  expect(within(must).queryByRole('button', { name: /Gỡ/ })).toBeNull()
  expect(within(must).getByText('Bắt buộc')).toBeTruthy()
  expect(screen.getByText('Tín đang dùng 11 skill')).toBeTruthy()
  expect(screen.getByText('3 skill được gán, 1 skill bắt buộc, Bộ Office 7 skill.')).toBeTruthy()
  expect(screen.getByText('+12 skill dùng chung đang ẩn vì công tắc bật.')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Gán skill' }).className).toContain('ghost')
})

test('B1b: chưa gán thì công tắc khoá kèm câu, Gán skill là nút chính, câu tự chọn trong 15 skill', async () => {
  const view: View = { ...B1_VIEW, only: false, assigned: [policy], effective: [], hidden: [], sharedCount: 15 }
  mountWith(fakeRpc({ botCaps: { skills: view } }), <BotSkills bot={bot} readOnly={false} />)
  expect(await screen.findByText('Khoá vì chưa gán skill nào. Gán skill đầu tiên thì công tắc tự bật.')).toBeTruthy()
  const sw = screen.getByRole('switch', { name: 'Chỉ dùng skill được gán' }) as HTMLButtonElement
  expect(sw.disabled).toBe(true)
  expect(sw.getAttribute('aria-checked')).toBe('false')
  expect(screen.getByText('Chưa gán skill nào. Tín tự chọn trong 15 skill dùng chung có hiệu lực ở space Kế toán.')).toBeTruthy()
  expect(screen.getByText('quy-dinh-hoa-don')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Gán skill' }).className).toContain('btn-primary')
})

test('B1c: chọn thêm tom-tat-hop-dong → "Đã chọn 4 · thêm tom-tat-hop-dong", Lưu gọi setSkills một lần với đủ danh sách', async () => {
  const ch = (id: string, name: string, kind: 'org' | 'mine', assigned: boolean) => ({ id, name, description: `mô tả ${name}`, scopeText: 'Phòng Kế toán', authorName: kind === 'org' ? 'Lan' : null, source: 'manual' as const, assigned })
  const choices = { org: [ch('k-doi', 'doi-soat-hoa-don', 'org', true), ch('k-hach', 'hach-toan-thue-gtgt', 'org', false)], mine: [ch('k-bao', 'bao-cao-cong-no', 'mine', true), ch('k-mail', 'viet-email-khach', 'mine', true), ch('k-tom', 'tom-tat-hop-dong', 'mine', false)] }
  const f = fakeRpc({ botCaps: { skills: B1_VIEW, choices } })
  mountWith(f, <BotSkills bot={bot} readOnly={false} />)
  await userEvent.click(await screen.findByRole('button', { name: 'Gán skill' }))
  const dlg = await screen.findByRole('dialog', { name: 'Gán skill cho Tín' })
  expect(await within(dlg).findByText('Đã chọn 3')).toBeTruthy()
  await userEvent.type(within(dlg).getByPlaceholderText('Tìm skill'), 'tom')
  expect(within(dlg).queryByText('hach-toan-thue-gtgt')).toBeNull()
  await userEvent.click(within(dlg).getByRole('checkbox'))
  expect(within(dlg).getByText('Đã chọn 4 · thêm tom-tat-hop-dong')).toBeTruthy()
  await userEvent.click(within(dlg).getByRole('button', { name: 'Lưu' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(calls(f, 'botCaps.setSkills')).toEqual([['botCaps.setSkills', { botId: 'tin', skillIds: ['k-doi', 'k-bao', 'k-mail', 'k-tom'] }]])
})

test('B1d: Xem danh sách mở hộp chỉ xem: Được gán, Bắt buộc, Có sẵn, Dùng chung 4 dòng đầu và "và 8 skill khác · Xem"', async () => {
  mountWith(fakeRpc({ botCaps: { skills: { ...B1_VIEW, assigned: [{ ...reconcile, assigned: { byName: 'Lan', at: new Date(2026, 10, 6) } }, report, email, policy] } } }), <BotSkills bot={bot} readOnly={false} />)
  await userEvent.click(await screen.findByRole('button', { name: 'Xem danh sách' }))
  const dlg = await screen.findByRole('dialog', { name: 'Tín đang dùng 11 skill' })
  expect(within(dlg).getAllByText('Gán bởi Lan · 06/11')).toHaveLength(2)
  expect(within(dlg).getByText('Bot tạo · 07/11')).toBeTruthy()
  expect(within(dlg).getByText('Bắt buộc · 1')).toBeTruthy()
  expect(within(dlg).getByText('Bộ Office · 7 skill')).toBeTruthy()
  expect(within(dlg).getByText(/đang ẩn vì công tắc bật/)).toBeTruthy()
  expect(within(dlg).getAllByText('khớp vì chủ bot thuộc phòng Kế toán')).toHaveLength(4)
  expect(within(dlg).queryByText('dung-chung-4')).toBeNull()
  await userEvent.click(within(dlg).getByRole('button', { name: /và 8 skill khác/ }))
  expect(within(dlg).getByText('dung-chung-11')).toBeTruthy()
  expect(within(dlg).queryByRole('button', { name: /Lưu|Gỡ/ })).toBeNull()
})

test('Gỡ dòng cuối cùng: setSkills rỗng, công tắc về tắt và khoá (theo view trả về)', async () => {
  const view: View = { ...B1_VIEW, assigned: [reconcile, policy] }
  const f = fakeRpc({ botCaps: { skills: view, choices: { org: [{ id: 'k-doi', name: 'doi-soat-hoa-don', description: '', scopeText: '', authorName: null, source: 'manual', assigned: true }], mine: [] } } })
  mountWith(f, <BotSkills bot={bot} readOnly={false} />)
  await userEvent.click(await screen.findByRole('button', { name: 'Gỡ doi-soat-hoa-don' }))
  await waitFor(() => expect((screen.getByRole('switch') as HTMLButtonElement).disabled).toBe(true))
  expect(calls(f, 'botCaps.setSkills')).toEqual([['botCaps.setSkills', { botId: 'tin', skillIds: [] }]])
  expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('false')
})

test('công tắc tắt/bật gọi setSkillsOnly', async () => {
  const f = fakeRpc({ botCaps: { skills: B1_VIEW } })
  mountWith(f, <BotSkills bot={bot} readOnly={false} />)
  await userEvent.click(await screen.findByRole('switch'))
  await waitFor(() => expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('false'))
  expect(calls(f, 'botCaps.setSkillsOnly')).toEqual([['botCaps.setSkillsOnly', { botId: 'tin', on: false }]])
  expect(screen.getByText('Đang tắt: Tín dùng skill được gán và mọi skill dùng chung có hiệu lực ở space Kế toán.')).toBeTruthy()
})

test('readOnly: không có Gỡ, Gán skill, công tắc chỉ xem', async () => {
  mountWith(fakeRpc({ botCaps: { skills: B1_VIEW } }), <BotSkills bot={bot} readOnly />)
  await screen.findByText('doi-soat-hoa-don')
  expect(screen.queryByRole('button', { name: /Gỡ/ })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Gán skill' })).toBeNull()
  expect((screen.getByRole('switch') as HTMLButtonElement).disabled).toBe(true)
})

test('skill plugin: dòng phụ có Plugin (đậm) và tên plugin', async () => {
  const f = fakeRpc({ botCaps: { skills: { ...B1_VIEW, assigned: [sk('k-pl', 'lap-bao-gia-b2b', { source: 'plugin', ownerKind: 'user', pluginName: 'ban-hang-b2b' })] } } })
  mountWith(f, <BotSkills bot={bot} readOnly={false} />)
  const row = (await screen.findByText('lap-bao-gia-b2b')).closest('.bsk-row') as HTMLElement
  expect(within(row).getByText('Plugin').tagName).toBe('B')
  expect(row.textContent).toContain('ban-hang-b2b')
})
