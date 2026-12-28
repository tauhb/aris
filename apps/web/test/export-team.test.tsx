import { screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { ExportTeam } from '../src/shell/ExportTeam.tsx'
import { fakeRpc } from './fake-rpc.ts'
import { mountWith } from './render-rpc.tsx'

const info = {
  spaceName: 'Công ty RMK',
  bots: [
    { id: 'b1', name: 'Tín', mascot: 'aris' as const, reason: null, playbooks: 1, routines: 1 },
    { id: 'b2', name: 'Lan', mascot: 'tron' as const, reason: null, playbooks: 1, routines: 0 },
    { id: 'b3', name: 'Minh', mascot: 'aris' as const, reason: 'Anh không phải chủ bot hay quản trị space', playbooks: 0, routines: 0 },
    { id: 'b4', name: 'Codey', mascot: 'aris' as const, reason: 'Chạy bằng CLI trên máy, chưa đóng gói được', playbooks: 0, routines: 0 },
  ],
}
const spaces = [{ id: 's1', name: 'Công ty RMK' }]
const ui = (onNotice = () => {}) => <ExportTeam spaces={spaces} defaultSpaceId="s1" onClose={() => {}} onNotice={onNotice} />

test('hiện bot, bot không xuất được mờ kèm lý do và không tick được', async () => {
  mountWith(fakeRpc({ teamExportInfo: info }), ui())
  expect(await screen.findByText('Tín')).toBeTruthy()
  expect(screen.getByText('Anh không phải chủ bot hay quản trị space')).toBeTruthy()
  expect(screen.getByText('Chạy bằng CLI trên máy, chưa đóng gói được')).toBeTruthy()
  expect((screen.getByLabelText('Chọn bot Minh') as HTMLInputElement).disabled).toBe(true)
  expect((screen.getByLabelText('Chọn bot Tín') as HTMLInputElement).checked).toBe(true)
  expect(screen.getByText('2 trong 4 được chọn')).toBeTruthy()
})

test('Tải về gọi teams.export với bot đã chọn, tải tệp và báo phần bị bỏ', async () => {
  const created: string[] = []
  Object.defineProperty(URL, 'createObjectURL', { value: (b: Blob) => { created.push(String(b.size)); return 'blob:x' }, configurable: true })
  Object.defineProperty(URL, 'revokeObjectURL', { value: () => {}, configurable: true })
  const notice = vi.fn()
  const f = fakeRpc({ teamExportInfo: info, teamExport: { fileName: 'doi-rmk.aris-team.md', content: '---\nformat: aris.team\n', notes: { otherSkills: 1, droppedGroups: 1 } } })
  mountWith(f, ui(notice))
  await screen.findByText('Tín')
  await userEvent.click(screen.getByLabelText('Chọn bot Lan'))
  await userEvent.clear(screen.getByLabelText('Tên đội'))
  await userEvent.type(screen.getByLabelText('Tên đội'), 'Đội RMK')
  await userEvent.click(screen.getByRole('button', { name: /Tải về/ }))
  await waitFor(() => expect(f.calls.find(([k]) => k === 'teams.export')).toBeTruthy())
  expect(f.calls.find(([k]) => k === 'teams.export')![1]).toEqual({ spaceId: 's1', botIds: ['b1'], name: 'Đội RMK', description: '' })
  await waitFor(() => expect(notice).toHaveBeenCalled())
  expect(String(notice.mock.calls[0]![0])).toContain('1 playbook của thành viên khác')
  expect(String(notice.mock.calls[0]![0])).toContain('1 nhóm')
  expect(created.length).toBe(1)
})

test('không chọn bot nào thì nút Tải về khoá', async () => {
  mountWith(fakeRpc({ teamExportInfo: info }), ui())
  await screen.findByText('Tín')
  await userEvent.click(screen.getByLabelText('Chọn bot Tín')); await userEvent.click(screen.getByLabelText('Chọn bot Lan'))
  expect((screen.getByRole('button', { name: /Tải về/ }) as HTMLButtonElement).disabled).toBe(true)
})
