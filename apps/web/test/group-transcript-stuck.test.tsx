import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { emptyGroup, groupReducer, type GroupThreadState } from '../src/chat/groupReducer.ts'
import { GroupTranscript } from '../src/shell/GroupTranscript.tsx'

afterEach(cleanup)
const members = [{ botId: 'b1', name: 'An', mascot: 'tron' }, { botId: 'b2', name: 'Bình', mascot: 'tron' }] as never
const base: GroupThreadState = { ...emptyGroup, loaded: true, runBots: { r1: 'b1', r2: 'b2' }, running: { r1: 'b1', r2: 'b2' }, activeRunId: 'r1' }
const ev = (s: GroupThreadState, seq: number, event: unknown) => groupReducer(s, { type: 'event', seq, event: event as never })
const stuck = (s: GroupThreadState, seq: number, runId: string, canSwitch = true) => ev(s, seq, { type: 'run.model_stuck', runId, model: 'a/m', canSwitch })
const show = (state: GroupThreadState, onSkipModel?: (runId: string) => void) =>
  render(<GroupTranscript state={state} members={members} onReply={vi.fn()} onReact={vi.fn()} onOpenBot={vi.fn()} onOpenGroup={vi.fn()} onSkipModel={onSkipModel} />)

test('NC5 nhóm: run.model_stuck hiện "AI chưa phản hồi." kèm tên bot và nút "Đổi AI", bấm gọi callback với runId', () => {
  const onSkipModel = vi.fn()
  show(stuck(base, 1, 'r2'), onSkipModel)
  expect(screen.getByText('AI chưa phản hồi.')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Đổi AI' }))
  expect(onSkipModel).toHaveBeenCalledTimes(1)
  expect(onSkipModel).toHaveBeenCalledWith('r2')
})

test('NC5 nhóm: hết model để đổi thì không có nút nào ("Thêm AI dự phòng" không có ở màn nhóm)', () => {
  show(stuck(base, 1, 'r1', false), vi.fn())
  expect(screen.getByText('AI chưa phản hồi.')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Đổi AI' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Thêm AI dự phòng' })).toBeNull()
})

test('NC5 nhóm: nhiều bot kẹt cùng lúc, mỗi lượt một dòng, xoá đúng lượt', () => {
  let s = stuck(stuck(base, 1, 'r1'), 2, 'r2')
  expect(Object.keys(s.stuckRuns).sort()).toEqual(['r1', 'r2'])
  s = ev(s, 3, { type: 'thread.progress', runId: 'r1', delta: 'x' })
  expect(Object.keys(s.stuckRuns)).toEqual(['r2'])
})

test('NC5 nhóm: token, tin bot, thẻ đổi model, lượt xong hay lỗi thì dòng của lượt đó biến mất', () => {
  const msg = (id: string, role: string, runId: string, blocks: unknown[]) => ({ type: 'thread.message.created', message: { id, seq: 9, role, runId, blocks, createdAt: new Date(), reactions: [], authorId: null } })
  const text = [{ type: 'text', text: 'ok' }]
  expect(stuck(base, 1, 'r1').stuckRuns).toHaveProperty('r1')
  expect(ev(stuck(base, 1, 'r1'), 2, msg('m1', 'bot', 'r1', text)).stuckRuns).toEqual({})
  expect(ev(stuck(base, 1, 'r1'), 2, msg('m1', 'system', 'r1', [{ type: 'card', card: { kind: 'model_switch' } }])).stuckRuns).toEqual({})
  // tin của bot khác không xoá
  expect(ev(stuck(base, 1, 'r1'), 2, msg('m1', 'bot', 'r2', text)).stuckRuns).toHaveProperty('r1')
  for (const type of ['run.completed', 'run.cancelled']) expect(ev(stuck(base, 1, 'r1'), 2, { type, runId: 'r1' }).stuckRuns).toEqual({})
  expect(ev(stuck(base, 1, 'r1'), 2, { type: 'run.failed', runId: 'r1', error: 'x' }).stuckRuns).toEqual({})
  expect(ev(stuck(base, 1, 'r1'), 2, { type: 'run.started', runId: 'r1', botId: 'b1' }).stuckRuns).toEqual({})
  expect(groupReducer(stuck(base, 1, 'r1'), { type: 'history', messages: [], eventSeq: 5, runBots: {}, active: [], people: {} }).stuckRuns).toEqual({})
})

test('NC5 nhóm: lượt kẹt đã không còn chạy thì không hiện dòng', () => {
  const { r1: _, ...running } = base.running
  show({ ...stuck(base, 1, 'r1'), running }, vi.fn())
  expect(screen.queryByText('AI chưa phản hồi.')).toBeNull()
})
