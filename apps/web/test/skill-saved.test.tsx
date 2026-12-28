import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import type { Message } from '@aris/contracts'
import { afterEach, expect, test } from 'vitest'
import { emptyGroup } from '../src/chat/groupReducer.ts'
import { emptyThread } from '../src/chat/reducer.ts'
import { RpcContext } from '../src/lib/rpc.ts'
import { GroupTranscript } from '../src/shell/GroupTranscript.tsx'
import { ThreadAccess } from '../src/shell/ThreadAccess.tsx'
import { Transcript } from '../src/shell/Transcript.tsx'
import { fakeRpc } from './fake-rpc.ts'

const card = (id: string, created: boolean, revision: number, at: Date) => ({
  id, seq: 1, role: 'bot' as const, runId: 'r1', createdAt: at, replyToId: null, reactions: [], via: null, rating: null, authorId: null,
  blocks: [{ type: 'card' as const, card: { kind: 'skill_saved', id: `c-${id}`, skillId: 'k1', name: 'bao-cao-cong-no', created, revision } }],
}) as unknown as Message

function mount(messages: Message[], over: Partial<ReturnType<typeof fakeRpc>['data']> = {}, readOnly = false) {
  const f = fakeRpc(over)
  render(
    <RpcContext.Provider value={f.rpc}>
      <ThreadAccess.Provider value={{ readOnly, personName: readOnly ? 'Lan' : null, canControl: true }}>
        <Transcript botName="Tín" botMascot="tin" state={{ ...emptyThread, loaded: true, messages }} />
      </ThreadAccess.Provider>
    </RpcContext.Provider>,
  )
  return f
}
afterEach(() => history.replaceState(null, '', '/'))

test('"Đã lưu skill tên · giờ · Xem · Hoàn tác" và "Đã cập nhật skill tên"', () => {
  mount([card('m1', true, 0, new Date(2026, 10, 8, 14, 20)), card('m2', false, 3, new Date(2026, 10, 8, 14, 32))])
  const lines = [...document.body.querySelectorAll('.skill-saved')].map((p) => p.textContent)
  expect(lines).toEqual(['Đã lưu skillbao-cao-cong-no· 14:20XemHoàn tác', 'Đã cập nhật skillbao-cao-cong-no· 14:32XemHoàn tác'])
  expect(document.getElementById('msg-m1')?.querySelector('.skill-saved')).toBeTruthy()
})

test('Hoàn tác gọi undoSave đúng bản trên thẻ; xong thì báo đã hoàn tác, hết nút', async () => {
  const f = mount([card('m1', false, 3, new Date())])
  await userEvent.click(screen.getByRole('button', { name: 'Hoàn tác' }))
  await waitFor(() => expect(f.calls).toContainEqual(['skills.undoSave', { skillId: 'k1', revision: 3 }]))
  expect(await screen.findByText(/Đã hoàn tác về bản trước/)).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Hoàn tác' })).toBeNull()
})

test('skill mới tạo: Hoàn tác hỏi lại trước khi lưu trữ; Huỷ thì không gọi; Lưu trữ thì gọi undoSave revision 0', async () => {
  const f = mount([card('m1', true, 0, new Date())])
  await userEvent.click(screen.getByRole('button', { name: 'Hoàn tác' }))
  expect(screen.getByText('Hoàn tác sẽ lưu trữ skill này.')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Huỷ' }))
  expect(f.calls.some(([n]) => n === 'skills.undoSave')).toBe(false)
  expect(screen.queryByText('Hoàn tác sẽ lưu trữ skill này.')).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Hoàn tác' }))
  await userEvent.click(screen.getByRole('button', { name: 'Lưu trữ' }))
  await waitFor(() => expect(f.calls).toContainEqual(['skills.undoSave', { skillId: 'k1', revision: 0 }]))
  expect(await screen.findByText(/Đã hoàn tác, bỏ skill này/)).toBeTruthy()
})

test('skill đã đổi sau lần lưu: câu ngắn, không lộ lỗi máy', async () => {
  mount([card('m1', false, 2, new Date())], { undoError: Object.assign(new Error('Skill đã đổi sau lần lưu này (revision 4)'), { code: 'CONFLICT' }) })
  await userEvent.click(screen.getByRole('button', { name: 'Hoàn tác' }))
  expect((await screen.findByRole('alert')).textContent).toBe('Skill đã đổi sau lần lưu này, không hoàn tác được.')
  expect(screen.getByRole('button', { name: 'Hoàn tác' })).toBeTruthy()
})

test('Xem mở trang Skills của tôi ở skill đó; người xem thread người khác không có Xem, Hoàn tác', async () => {
  mount([card('m1', true, 0, new Date())])
  await userEvent.click(screen.getByRole('button', { name: 'Xem' }))
  expect(`${location.pathname}${location.search}`).toBe('/app/skills/mine?skill=bao-cao-cong-no')
  cleanup()
  mount([card('m1', true, 0, new Date())], {}, true)
  expect(screen.queryByRole('button', { name: 'Hoàn tác' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Xem' })).toBeNull()
})

test('nhóm: thẻ mang chủ skill; chủ có Xem, Hoàn tác; người khác chỉ thấy dòng', async () => {
  const m = card('m1', false, 2, new Date())
  ;(m.blocks[0] as unknown as { card: Record<string, unknown> }).card.ownerUserId = 'u1'
  const group = (meId: string) => {
    const f = fakeRpc()
    render(
      <RpcContext.Provider value={f.rpc}>
        <GroupTranscript state={{ ...emptyGroup, loaded: true, runBots: { r1: 'lan' }, messages: [m] }} members={[{ botId: 'lan', name: 'Lan', mascot: 'tin' }]} meId={meId}
          onReply={() => {}} onReact={() => {}} onOpenBot={() => {}} onOpenGroup={() => {}} />
      </RpcContext.Provider>,
    )
    return f
  }
  group('u2')
  expect(document.body.querySelector('.skill-saved')?.textContent).toContain('bao-cao-cong-no')
  expect(screen.queryByRole('button', { name: 'Xem' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Hoàn tác' })).toBeNull()
  cleanup()
  const f = group('u1')
  expect(screen.getByRole('button', { name: 'Xem' })).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Hoàn tác' }))
  await waitFor(() => expect(f.calls).toContainEqual(['skills.undoSave', { skillId: 'k1', revision: 2 }]))
})
