import { screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { expect, test } from 'vitest'
import { KINDS } from '../src/settings/usage/rollup.ts'
import { MemoryPanel } from '../src/shell/MemoryPanel.tsx'
import { mountWith } from './admin-helpers.tsx'
import { fakeRpc } from './fake-rpc.ts'

const BOT = { id: 'b1', name: 'Tín', mascot: 'tin' }
const open = async () => userEvent.click(await screen.findByRole('button', { name: 'Ghi chú của bạn' }))

test('chủ bot: công tắc "Tự nhớ điều bạn nói" bật, tắt được', async () => {
  const f = fakeRpc()
  mountWith(f, <MemoryPanel bot={BOT} tick={0} compact />)
  await open()
  const sw = await screen.findByRole('switch', { name: 'Tự nhớ điều bạn nói' }) as HTMLInputElement
  expect(sw.checked).toBe(true)
  await userEvent.click(sw)
  await waitFor(() => expect(f.calls).toContainEqual(['memory.setReview', { botId: 'b1', on: false }]))
  await waitFor(() => expect(sw.checked).toBe(false))
})

test('công ty tắt: công tắc mờ, tắt, dòng "Quản trị đã tắt"', async () => {
  mountWith(fakeRpc({ memoryReview: { b1: { on: true, orgOn: false, canChange: true } } }), <MemoryPanel bot={BOT} tick={0} compact />)
  await open()
  const sw = await screen.findByRole('switch', { name: 'Tự nhớ điều bạn nói' }) as HTMLInputElement
  expect(sw.checked).toBe(false)
  expect(sw.disabled).toBe(true)
  expect(screen.getByText('Quản trị đã tắt')).toBeTruthy()
})

test('người không phải chủ bot không thấy công tắc', async () => {
  mountWith(fakeRpc({ memoryReview: { b1: { on: true, orgOn: true, canChange: false } } }), <MemoryPanel bot={BOT} tick={0} compact />)
  await open()
  await screen.findByText(/Chưa có ghi chú/)
  expect(screen.queryByRole('switch', { name: 'Tự nhớ điều bạn nói' })).toBeNull()
})

test('mục tự nhớ có nhãn "Tự nhớ"; nhãn usage memory_review', async () => {
  const item = { id: 'aa11', text: 'Thích báo cáo gạch đầu dòng ngắn', by: { kind: 'review' as const, id: 'b1', name: 'Tự nhớ', mascot: null, me: false }, at: new Date(), canEdit: true }
  mountWith(fakeRpc({ memory: { 'bot:b1': { revision: 3, spaceId: 's1', spaceName: 'Cá nhân', canEdit: true, canAdd: true, items: [item], last: null } } }), <MemoryPanel bot={BOT} tick={0} compact />)
  await open()
  expect(await screen.findByText('Tự nhớ')).toBeTruthy()
  expect(screen.queryByText(/Tự nhớ ghi/)).toBeNull()
  expect(KINDS.memory_review).toEqual({ label: 'Tự nhớ', hint: 'Rà lượt chat để nhớ điều chủ bot nói' })
})
