import { render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, test } from 'vitest'
import { ComputerCard, ComputerScreen } from '../src/computer/ComputerCard.tsx'
import { frameAt, splitSessions, stepDelay, tilesOf, type Ev } from '../src/computer/replay-model.ts'
import { toScreen } from '../src/computer/streamUrl.ts'
import { leaseLeft } from '../src/computer/Viewer.tsx'
import { RpcContext } from '../src/lib/rpc.ts'
import { ThreadAccess } from '../src/shell/ThreadAccess.tsx'
import { NeedCard, type Need } from '../src/shell/NeedCard.tsx'
import { fakeRpc } from './fake-rpc.ts'

const wrap = (f: ReturnType<typeof fakeRpc>, ui: React.ReactNode) => render(<QueryClientProvider client={new QueryClient()}><RpcContext.Provider value={f.rpc}>{ui}</RpcContext.Provider></QueryClientProvider>)
const need: Need = { kind: 'need', id: 'n1', botId: 'b1', reason: 'Cần mã xác minh SMS', frameFileId: 'f1', state: 'waiting', since: new Date().toISOString() }

test('thẻ Cần bạn đang chờ có 3 nút; gửi mã an toàn gọi typeSecret và không để mã lại trên trang', async () => {
  const f = fakeRpc()
  wrap(f, <NeedCard card={need} botName="Aris" />)
  expect(screen.getByRole('button', { name: 'Mở máy và nhập' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Bỏ qua việc này' })).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Gửi mã an toàn' }))
  await userEvent.type(screen.getByLabelText('Mã gửi cho Aris'), '246810')
  await userEvent.click(screen.getByRole('button', { name: 'Gửi vào trang' }))
  await waitFor(() => expect(f.calls).toContainEqual(['computer.typeSecret', { botId: 'b1', cardId: 'n1', value: '246810', submit: true }]))
  await waitFor(() => expect(document.body.innerHTML).not.toContain('246810'))
})

test('thẻ Cần bạn đã xong chỉ còn một dòng, không còn nút', () => {
  wrap(fakeRpc(), <NeedCard card={{ ...need, state: 'done' }} botName="Aris" />)
  expect(screen.getByText(/Đã xong/)).toBeTruthy()
  expect(screen.queryAllByRole('button')).toHaveLength(0)
})

test('màn máy: trạng thái, ảnh và hai nút; section Máy tính không còn màn, giữ số liệu', async () => {
  wrap(fakeRpc(), <><ComputerScreen botId="b1" botName="Aris" /><ComputerCard botId="b1" botName="Aris" /></>)
  expect((await screen.findAllByText('Đang chạy')).length).toBe(2)
  expect(screen.getByText('Mở trang · vi.wikipedia.org')).toBeTruthy()
  expect(screen.getByText('38')).toBeTruthy()
  expect(screen.getByText('bao-cao.xlsx')).toBeTruthy()
  const section = screen.getByRole('region', { name: 'Máy tính' })
  expect(section.querySelector('.pc-thumb')).toBeNull()
  expect(within(section).queryByRole('button', { name: /Điều khiển|^Xem$/ })).toBeNull()
  expect(screen.getByRole('button', { name: /Mở màn hình máy Aris/ })).toBeTruthy()
  expect(screen.getByRole('button', { name: /Điều khiển/ })).toHaveProperty('disabled', false)
})

test('chỉ tay đổi toạ độ khung hiển thị sang màn 1024×640', () => {
  expect(toScreen(576, 360, { left: 0, top: 0, width: 1152, height: 720 })).toEqual({ x: 512, y: 320 })
  expect(toScreen(2000, -5, { left: 0, top: 0, width: 1152, height: 720 })).toEqual({ x: 1023, y: 0 })
})

test('đồng hồ lease đếm ngược, gợi ý thêm 15 phút khi còn dưới 1 phút', () => {
  const now = Date.now()
  expect(leaseLeft(new Date(now + 14 * 60_000 + 12_000), now)).toEqual({ left: 852_000, text: '14:12', soon: false })
  expect(leaseLeft(new Date(now + 40_000), now).soon).toBe(true)
})

const e = (seq: number, min: number, kind = 'act', frame: string | null = null): Ev => ({ id: `e${seq}`, seq, kind, data: {}, frameFileId: frame, createdAt: new Date(Date.UTC(2026, 10, 2, 1, min)) })

test('xem lại: cắt phiên theo khoảng nghỉ 20 phút, gộp đoạn người điều khiển, chọn đúng ảnh mốc', () => {
  const evs = [e(1, 0, 'navigate'), e(2, 1, 'observe', 'f1'), e(3, 2, 'human'), e(4, 4, 'human', 'h1'), e(5, 5, 'act'), e(6, 6, 'observe', 'f2'), e(7, 40, 'navigate')]
  const s = splitSessions(evs)
  expect(s.map((x) => x.length)).toEqual([6, 1])
  expect(tilesOf(s[0]).map((t) => (t.kind === 'frame' ? t.ev.frameFileId : `${t.minutes}p`))).toEqual(['f1', '2p', 'f2'])
  expect(frameAt(s[0], 5)).toBe('h1')
  expect(frameAt(s[0], 1)).toBe('f1')
  expect(stepDelay(evs[0], evs[1], 4)).toBe(750)
  expect(stepDelay(evs[0], evs[1], 'frames')).toBe(1000)
})

test('nhật ký gộp ảnh mốc liền nhau lúc người điều khiển', async () => {
  const { groupHuman } = await import('../src/computer/replay-model.ts')
  const h = (seq: number, data: unknown) => ({ ...e(seq, seq, 'human', 'f'), data })
  const g = groupHuman([h(1, { start: true }), h(2, {}), h(3, {}), h(4, {}), h(5, { end: true }), e(6, 6, 'navigate')])
  expect(g.map((x) => x.frames ?? x.seq)).toEqual([1, 3, 5, 6])
})

test('thẻ Cần bạn khi xem thread của Lan: câu chờ đúng bản vẽ', () => {
  wrap(fakeRpc(), <ThreadAccess.Provider value={{ readOnly: true, personName: 'Lan' }}><NeedCard card={need} botName="Tín" /></ThreadAccess.Provider>)
  expect(screen.getByText('Chờ Lan làm trên máy hoặc gửi mã cho Tín.')).toBeTruthy()
})

const asleep = (canControl: boolean, over: Record<string, unknown> = {}) => {
  const f = fakeRpc()
  ;(f.rpc as any).computer.status = async () => ({ online: false, state: 'sleeping', canControl, computerId: 'c1', activity: null, frameFileId: null, lease: null, today: { actions: 0, frames: 0, minutes: 0 }, files: [], ...over })
  return f
}
const WAKE_NOTE = 'Chỉ chủ bot hoặc quản trị space đánh thức được máy. Tín tự thức khi cần.'

test('nút Đánh thức bị khoá vì thiếu quyền: có dòng giải thích dưới nút; đủ quyền hay thiếu máy thì không có', async () => {
  const { unmount } = wrap(asleep(false), <ComputerScreen botId="b1" botName="Tín" />)
  expect(await screen.findByText(WAKE_NOTE)).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Đánh thức' })).toHaveProperty('disabled', true)
  unmount()
  const ok = wrap(asleep(true), <ComputerScreen botId="b1" botName="Tín" />)
  await screen.findByRole('button', { name: 'Đánh thức' })
  expect(screen.queryByText(WAKE_NOTE)).toBeNull()
  ok.unmount()
  wrap(asleep(true, { computerId: null }), <ComputerScreen botId="b1" botName="Tín" />)
  expect(await screen.findByRole('button', { name: 'Đánh thức' })).toHaveProperty('disabled', true)
  expect(screen.queryByText(WAKE_NOTE)).toBeNull()
})
