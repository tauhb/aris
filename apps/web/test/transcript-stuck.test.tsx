import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { emptyThread } from '../src/chat/reducer.ts'
import { ThreadAccess } from '../src/shell/ThreadAccess.tsx'
import { renderCard, Transcript } from '../src/shell/Transcript.tsx'
import type { Message } from '@aris/contracts'
import { fakeRpc } from './fake-rpc.ts'
import { mountWith } from './render-rpc.tsx'
import { subagentGroups } from '../src/shell/SubagentCard.tsx'

afterEach(cleanup)
const show = (stuck: { runId: string; model: string; canSwitch: boolean } | null, props: { onSkipModel?: (runId: string) => void; onEditModels?: () => void } = {}) =>
  render(<Transcript botName="Tín" botMascot="tron" state={{ ...emptyThread, loaded: true, activeRunId: 'r1', stuck }} {...props} />)

test('NC5 lượt kẹt còn model dự phòng: có nút "Đổi AI", bấm gọi onSkipModel', () => {
  const onSkipModel = vi.fn()
  show({ runId: 'r1', model: 'a/m', canSwitch: true }, { onSkipModel, onEditModels: vi.fn() })
  expect(screen.getByText('AI chưa phản hồi.')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Đổi AI' }))
  expect(onSkipModel).toHaveBeenCalledTimes(1)
  expect(onSkipModel).toHaveBeenCalledWith('r1')
  expect(screen.queryByRole('button', { name: 'Thêm AI dự phòng' })).toBeNull()
})

test('NC5 hết model để đổi: chỉ có "Thêm AI dự phòng", không có "Đổi AI"', () => {
  const onEditModels = vi.fn()
  show({ runId: 'r1', model: 'a/m', canSwitch: false }, { onSkipModel: vi.fn(), onEditModels })
  expect(screen.queryByRole('button', { name: 'Đổi AI' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Thêm AI dự phòng' }))
  expect(onEditModels).toHaveBeenCalledTimes(1)
})

test('NC5 không kẹt, hoặc kẹt của lượt khác: không có dòng', () => {
  show(null, { onSkipModel: vi.fn() })
  expect(screen.queryByText('AI chưa phản hồi.')).toBeNull()
  cleanup()
  show({ runId: 'r0', model: 'a/m', canSwitch: true }, { onSkipModel: vi.fn() })
  expect(screen.queryByText('AI chưa phản hồi.')).toBeNull()
})

test('NC5 chế độ chỉ đọc: ẩn dòng kẹt và nút "Đổi AI"', () => {
  render(<ThreadAccess.Provider value={{ readOnly: true, personName: 'Lan' }}><Transcript botName="Tín" botMascot="tron" state={{ ...emptyThread, loaded: true, activeRunId: 'r1', stuck: { runId: 'r1', model: 'a/m', canSwitch: true } }} onSkipModel={vi.fn()} /></ThreadAccess.Provider>)
  expect(screen.queryByText('AI chưa phản hồi.')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Đổi AI' })).toBeNull()
})

test('NC6 tin bot có thẻ citations: chip trích dẫn mở panel, dòng Nguồn, không có thẻ riêng', async () => {
  const item = { n: 1, sourceId: 's1', chunkId: 'c7', collectionId: 'k1', title: 'Chính sách đổi trả và bảo hành.docx', loc: { heading: 'Mục 3' } }
  const m = { id: 'm1', role: 'bot', runId: 'r1', createdAt: new Date(), reactions: [], blocks: [{ type: 'text', text: 'Đổi được **ngay** [1]. Mảng `a [1]`.' }, { type: 'card', card: { kind: 'citations', items: [item] } }] } as unknown as Message
  expect(renderCard(m, { botName: 'Tín', botMascot: 'tron', answered: false, wf: subagentGroups([]) })).toBeNull()
  mountWith(fakeRpc(), <Transcript botName="Tín" botMascot="tron" state={{ ...emptyThread, loaded: true, messages: [m] }} />)
  expect(screen.getByText('ngay').tagName).toBe('STRONG')
  expect(screen.getByText('a [1]')).toBeTruthy()
  const chip = screen.getByRole('button', { name: 'Trích dẫn 1: Chính sách đổi trả và bảo hành.docx' })
  expect(screen.getByRole('button', { name: /\[1\] Chính sách đổi trả và bảo hành\.docx/ })).toBeTruthy()
  expect(screen.queryByRole('complementary', { name: 'Trích dẫn' })).toBeNull()
  fireEvent.click(chip)
  expect(screen.getByRole('complementary', { name: 'Trích dẫn' })).toBeTruthy()
  expect(chip.getAttribute('aria-pressed')).toBe('true')
  expect(await screen.findByText(/Trong 7 ngày kể từ ngày nhận hàng/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Đóng panel trích dẫn' }))
  expect(screen.queryByRole('complementary', { name: 'Trích dẫn' })).toBeNull()
})
