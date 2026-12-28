import { render, screen } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { expect, test } from 'vitest'
import { NewGroup } from '../src/shell/NewGroup.tsx'

const bot = (id: string, name: string, extra = {}) => ({ id, spaceId: 's1', name, mascot: 'tron' as const, description: '', instructions: '', modelProvider: 'c', modelId: 'm', thinking: null, engine: 'dsh' as const, agent: null, agentComputerId: null, agentModel: null, needsReview: null, pinned: false, unread: 0, notify: 'all' as const, waiting: null, lastRun: null, last: null, fleetEnabled: false, sectionId: null, parent: null, linked: false, costReport: 'near_limit' as const, approvalMode: 'ask' as const, modelUsable: true, canManage: true, ...extra })

test('chọn đủ 2 bot mới tạo được; bot CLI không có trong danh sách', async () => {
  const made: unknown[] = []
  render(<NewGroup spaces={[{ id: 's1', name: 'Kế toán' }]} defaultSpaceId="s1"
    bots={[bot('b1', 'Tín'), bot('b2', 'Hà'), bot('b3', 'Cli', { engine: 'agent' })]}
    onCreate={async (v) => { made.push(v) }} onClose={() => {}} />)
  expect(screen.queryByRole('checkbox', { name: 'Cli' })).toBeNull()
  await userEvent.type(screen.getByLabelText('Tên nhóm'), 'Chốt sổ')
  await userEvent.click(screen.getByRole('checkbox', { name: 'Tín' }))
  expect((screen.getByRole('button', { name: 'Tạo nhóm' }) as HTMLButtonElement).disabled).toBe(true)
  await userEvent.click(screen.getByRole('checkbox', { name: 'Hà' }))
  await userEvent.click(screen.getByRole('button', { name: 'Tạo nhóm' }))
  expect(made).toEqual([{ spaceId: 's1', name: 'Chốt sổ', botIds: ['b1', 'b2'] }])
})

test('lỗi API hiện trong hộp', async () => {
  render(<NewGroup spaces={[{ id: 's1', name: 'K' }]} defaultSpaceId="s1" bots={[bot('b1', 'Tín'), bot('b2', 'Hà')]}
    onCreate={async () => { throw new Error('Cần là chủ bot hoặc quản trị space để đưa bot vào nhóm') }} onClose={() => {}} />)
  await userEvent.type(screen.getByLabelText('Tên nhóm'), 'X')
  await userEvent.click(screen.getByRole('checkbox', { name: 'Tín' }))
  await userEvent.click(screen.getByRole('checkbox', { name: 'Hà' }))
  await userEvent.click(screen.getByRole('button', { name: 'Tạo nhóm' }))
  expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Cần là chủ bot hoặc quản trị space để đưa bot vào nhóm')
})

test('bot đầu tiên được chọn có nhãn Bot chính; bỏ chọn thì bot kế lên thay; thiếu tên thì chưa tạo được', async () => {
  render(<NewGroup spaces={[{ id: 's1', name: 'K' }]} defaultSpaceId="s1" bots={[bot('b1', 'Tín'), bot('b2', 'Hà'), bot('b3', 'Mai')]}
    onCreate={async () => {}} onClose={() => {}} />)
  await userEvent.click(screen.getByRole('checkbox', { name: 'Hà' }))
  await userEvent.click(screen.getByRole('checkbox', { name: 'Tín' }))
  const tagOf = (name: string) => screen.getByRole('checkbox', { name }).closest('label')?.querySelector('.ng-tag')?.textContent ?? ''
  expect(tagOf('Hà')).toBe('Bot chính')
  expect(tagOf('Tín')).toBe('')
  expect((screen.getByRole('button', { name: 'Tạo nhóm' }) as HTMLButtonElement).disabled).toBe(true)
  await userEvent.click(screen.getByRole('checkbox', { name: 'Hà' }))
  expect(tagOf('Tín')).toBe('Bot chính')
})

test('nhiều space: đổi space thì danh sách bot đổi theo và bỏ chọn cũ', async () => {
  const made: unknown[] = []
  render(<NewGroup spaces={[{ id: 's1', name: 'Kế toán' }, { id: 's2', name: 'Bán hàng' }]} defaultSpaceId="s1"
    bots={[bot('b1', 'Tín'), bot('b2', 'Hà'), bot('b3', 'Mai', { spaceId: 's2' }), bot('b4', 'Lan', { spaceId: 's2' })]}
    onCreate={async (v) => { made.push(v) }} onClose={() => {}} />)
  expect(screen.queryByRole('checkbox', { name: 'Mai' })).toBeNull()
  await userEvent.click(screen.getByRole('checkbox', { name: 'Tín' }))
  await userEvent.selectOptions(screen.getByLabelText('Space'), 's2')
  expect(screen.queryByRole('checkbox', { name: 'Tín' })).toBeNull()
  await userEvent.type(screen.getByLabelText('Tên nhóm'), 'Bán')
  await userEvent.click(screen.getByRole('checkbox', { name: 'Mai' }))
  await userEvent.click(screen.getByRole('checkbox', { name: 'Lan' }))
  await userEvent.click(screen.getByRole('button', { name: 'Tạo nhóm' }))
  expect(made).toEqual([{ spaceId: 's2', name: 'Bán', botIds: ['b3', 'b4'] }])
})
