// Thẻ và luật tệp tách theo phiên: bot cùng một mà phiên riêng và phiên nhóm không đụng thẻ của nhau.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { groupSession, privateSession } from '../src/session-key.ts'
import { said, startGroupHarness } from './helpers/group-harness.ts'

let h: Awaited<ReturnType<typeof startGroupHarness>>
beforeAll(async () => { h = await startGroupHarness() })
afterAll(async () => { await h.close() })

const cardsIn = async (thread: string, kind: string, state?: string, mark?: string) => (await h.msgs(thread)).flatMap((m) => m.blocks.filter((b: any) => b.type === 'card' && b.card.kind === kind && (!state || b.card.state === state) && (!mark || JSON.stringify(b.card).includes(mark))))
const toolTexts = () => JSON.stringify(h.mock.requests.flatMap((r) => r.messages.filter((m) => m.role === 'tool').map((m) => m.content)))

test('thẻ duyệt của phiên nhóm nằm ở thread nhóm, tool chạy trên bot thật', async () => {
  h.mock.script({ when: said('ghi nhóm'), reply: { toolCall: { name: 'write_file', args: { path: 'nhom.txt', content: 'x' } } } })
  const run = await h.grp('b2', 'ghi nhóm')
  await h.until(async () => (await cardsIn(h.threadId, 'tool-approval', 'waiting')).length === 1)
  expect(await cardsIn('th-b2', 'tool-approval', 'waiting')).toEqual([])
  const card = (await cardsIn(h.threadId, 'tool-approval', 'waiting'))[0] as any
  expect(card.card.botId).toBe('b2')
  await h.rt.gate.answer({ cardId: card.card.id, userId: 'u1', decision: 'once' })
  await h.done(run)
  expect(toolTexts()).toContain('Đã ghi nhom.txt')
})

test('tin mới ở phiên nhóm không huỷ thẻ đang chờ của phiên riêng, và ngược lại', async () => {
  const waiting = (thread: string, mark: string) => cardsIn(thread, 'tool-approval', 'waiting', mark)
  const script = (text: string, path: string) => h.mock.script({ when: said(text), reply: { toolCall: { name: 'write_file', args: { path, content: 'x' } } } })
  // Cả hai phiên cùng chờ thẻ duyệt.
  script('ghi riêng 1', 'rieng-1.txt'); script('ghi nhóm 1', 'nhom-1.txt')
  await h.priv('b2', 'ghi riêng 1')
  await h.grp('b2', 'ghi nhóm 1')
  await h.until(async () => (await waiting('th-b2', 'rieng-1.txt')).length === 1 && (await waiting(h.threadId, 'nhom-1.txt')).length === 1)
  // Tin mới ở nhóm: thẻ nhóm bị bỏ, thẻ riêng vẫn chờ.
  h.mock.script({ when: said('tin mới nhóm'), reply: { text: 'ok' } })
  await h.done(await h.grp('b2', 'tin mới nhóm'))
  expect(await cardsIn(h.threadId, 'tool-approval', 'cancelled', 'nhom-1.txt')).toHaveLength(1)
  expect(await waiting('th-b2', 'rieng-1.txt')).toHaveLength(1)
  // Ngược lại: nhóm có thẻ mới, tin mới ở phiên riêng chỉ bỏ thẻ riêng, thẻ nhóm vẫn chờ.
  script('ghi nhóm 2', 'nhom-2.txt')
  await h.grp('b2', 'ghi nhóm 2')
  await h.until(async () => (await waiting(h.threadId, 'nhom-2.txt')).length === 1)
  h.mock.script({ when: said('tin mới riêng'), reply: { text: 'ok' } })
  await h.done(await h.priv('b2', 'tin mới riêng'))
  expect(await cardsIn('th-b2', 'tool-approval', 'cancelled', 'rieng-1.txt')).toHaveLength(1)
  expect(await waiting(h.threadId, 'nhom-2.txt')).toHaveLength(1)
  // Dọn: Dừng phiên nhóm thì thẻ nhóm mới đóng.
  await h.rt.supervisor.cancel(groupSession('b2', h.threadId), { stop: true })
  await h.until(async () => (await waiting(h.threadId, 'nhom-2.txt')).length === 0)
})

test('thẻ hỏi: Dừng phiên nhóm không huỷ thẻ hỏi phiên riêng', async () => {
  h.mock.script({ when: said('hỏi riêng'), reply: { toolCall: { name: 'ask_user', args: { question: 'R?', options: ['a', 'b'] } } } })
  h.mock.script({ when: said('hỏi nhóm'), reply: { toolCall: { name: 'ask_user', args: { question: 'N?', options: ['a', 'b'] } } } })
  await h.priv('b1', 'hỏi riêng')
  await h.grp('b1', 'hỏi nhóm')
  await h.until(async () => (await cardsIn('th-b1', 'ask', 'waiting')).length === 1 && (await cardsIn(h.threadId, 'ask', 'waiting')).length === 1)
  await h.rt.supervisor.cancel(groupSession('b1', h.threadId), { stop: true })
  await h.until(async () => (await cardsIn(h.threadId, 'ask', 'waiting')).length === 0)
  expect(await cardsIn('th-b1', 'ask', 'waiting')).toHaveLength(1)
  // Dọn: Dừng phiên riêng thì thẻ riêng mới đóng.
  await h.rt.supervisor.cancel(privateSession('b1'), { stop: true })
  await h.until(async () => (await cardsIn('th-b1', 'ask', 'waiting')).length === 0)
})

test('hai phiên cùng bot đọc rồi ghi cùng tệp: phiên thứ hai nhận CONFLICT dù cùng bot', async () => {
  h.mock.script({ when: said('tạo tệp'), reply: { toolCall: { name: 'write_file', args: { path: 'chung.txt', content: 'goc' } } } })
  h.mock.script({ when: (r) => r.lastRole === 'tool' && JSON.stringify(r.messages).includes('tạo tệp'), reply: { text: 'ok' } })
  await h.done(await h.priv('b1', 'tạo tệp'))
  h.mock.script({ when: said('ghi đè nhóm'), reply: { toolCall: { name: 'write_file', args: { path: 'chung.txt', content: 'nhom' } } } })
  h.mock.script({ when: (r) => r.lastRole === 'tool' && JSON.stringify(r.messages).includes('ghi đè nhóm'), reply: { text: 'ok' } })
  await h.done(await h.grp('b1', 'ghi đè nhóm'))
  const req = h.mock.requests.findLast((r) => r.lastRole === 'tool' && JSON.stringify(r.messages).includes('ghi đè nhóm'))
  expect(JSON.stringify(req?.messages)).toContain('CONFLICT')
})

test('hai phiên cùng bot gọi tool với cùng mã gọi thô: kết quả về đúng thread của từng phiên', async () => {
  // Mã gọi do provider sinh và chỉ chắc duy nhất trong một session, nên hai phiên có thể trùng. Sổ lượt-của-lời-gọi ở bridge phải khoá kèm id agent,
  // nếu không phiên ghi sau đè lượt của phiên ghi trước và tệp đính kèm của phiên trước rơi vào thread của phiên sau.
  for (const [path, content] of [['rieng-trung.txt', 'RIENG'], ['nhom-trung.txt', 'NHOM']]) await h.rt.computers.call('b2', 'fs.write', { path, content, encoding: 'utf8' }, 5000)
  const script = (text: string, path: string) => h.mock.script({ when: said(text), reply: { toolCall: { name: 'attach_file', args: { path }, id: 'call_trung' } } })
  script('đính riêng', 'rieng-trung.txt'); script('đính nhóm', 'nhom-trung.txt')
  const waiting = (thread: string, mark: string) => cardsIn(thread, 'tool-approval', 'waiting', mark)
  const approve = async (thread: string, mark: string) => {
    const card = (await waiting(thread, mark))[0] as any
    await h.rt.gate.answer({ cardId: card.card.id, userId: 'u1', decision: 'once' })
  }
  // Phiên riêng vào cổng duyệt trước, phiên nhóm sau: phiên nhóm là bên ghi sau cùng vào sổ. Duyệt phiên riêng trước để nó chạy khi sổ đang mang lượt của phiên nhóm.
  const p = await h.priv('b2', 'đính riêng')
  await h.until(async () => (await waiting('th-b2', 'rieng-trung.txt')).length === 1)
  const g = await h.grp('b2', 'đính nhóm')
  await h.until(async () => (await waiting(h.threadId, 'nhom-trung.txt')).length === 1)
  await approve('th-b2', 'rieng-trung.txt')
  await h.done(p)
  await approve(h.threadId, 'nhom-trung.txt')
  await h.done(g)
  const filesIn = async (thread: string) => (await h.msgs(thread)).flatMap((m) => m.blocks).filter((b: any) => b.type === 'file').map((b: any) => b.name)
  expect(await filesIn('th-b2')).toEqual(['rieng-trung.txt'])
  expect(await filesIn(h.threadId)).toEqual(['nhom-trung.txt'])
})

test('runner chết khi thẻ hỏi của phiên nhóm còn chờ: ghi chú "hỏi lại" chỉ vào phiên nhóm, không vào phiên riêng của cùng bot', async () => {
  h.mock.script({ when: said('hỏi nhóm rồi chết'), reply: { toolCall: { name: 'ask_user', args: { question: 'C?', options: ['a', 'b'] } } } })
  await h.grp('b1', 'hỏi nhóm rồi chết')
  await h.until(async () => (await cardsIn(h.threadId, 'ask', 'waiting')).length === 1)
  process.kill(h.rt.supervisor.runnerOf('s1')!.pid, 'SIGKILL')
  await h.until(async () => (await cardsIn(h.threadId, 'ask', 'stale')).length === 1)
  // Phiên riêng mở lại trước: nếu ghi chú khoá theo bot thật thì nó sẽ lấy mất ghi chú của phiên nhóm.
  h.mock.script({ when: said('riêng sau khi chết'), reply: { text: 'ok' } })
  await h.done(await h.priv('b1', 'riêng sau khi chết'))
  h.mock.script({ when: said('nhóm sau khi chết'), reply: { text: 'ok' } })
  await h.done(await h.grp('b1', 'nhóm sau khi chết'))
  const sent = (text: string) => JSON.stringify(h.mock.requests.find((r) => r.lastUserText === text)?.messages)
  expect(sent('riêng sau khi chết')).not.toContain('cần hỏi lại')
  expect(sent('nhóm sau khi chết')).toContain('cần hỏi lại')
})
