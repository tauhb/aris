// GĐ 1 §10: phiên việc nền (thread 'work') là phiên riêng `<bot>+<thread>`, chạy song song với chat mà không lẫn lịch sử, Dừng không lan.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createWorkThread, privateSessionKey, schema } from '@aris/db'
import { asSession, privateSession } from '../src/session-key.ts'
import { said, startGroupHarness } from './helpers/group-harness.ts'

let h: Awaited<ReturnType<typeof startGroupHarness>>
beforeAll(async () => { h = await startGroupHarness() })
afterAll(async () => { await h?.close() })

/** Thread việc nền của chủ bot b1 và khoá phiên của nó. */
async function work() {
  const th = await h.db.transaction((tx) => createWorkThread(tx, { botId: 'b1', userId: 'u1' }))
  return { thread: th.id, key: asSession(privateSessionKey(th, { id: 'b1', ownerId: 'u1' })) }
}
let n = 0
async function sendWork(w: Awaited<ReturnType<typeof work>>, text: string) {
  const id = `w${++n}`
  await h.db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: w.thread, botId: 'b1' })
  await h.rt.supervisor.prompt({ botId: w.key, runId: id, text, mode: 'followup' })
  return id
}

test('khoá phiên việc nền tách khỏi chat, kể cả với chủ bot', async () => {
  const w = await work()
  expect(w.key).toBe(`b1+${w.thread}`)
  expect(w.key).not.toBe(privateSession('b1'))
  expect(() => asSession(`${w.key}#2`)).toThrow(/khoá phiên sai/)
})

test('chat và việc nền chạy chồng thời gian, không lẫn lịch sử', async () => {
  const w = await work()
  h.mock.script({ when: said('chat chậm'), delayMs: 6000, reply: { text: 'TRA-LOI-CHAT' } })
  h.mock.script({ when: said('việc nhanh'), reply: { text: 'TRA-LOI-VIEC' } })
  const c = await h.priv('b1', 'chat chậm')
  await h.until(() => h.mock.requests.some((r) => r.lastUserText === 'chat chậm'))
  const j = await sendWork(w, 'việc nhanh')
  await h.done(j)
  expect(await h.statusOf(c)).toBe('running')
  await h.done(c)
  const inChat = JSON.stringify(await h.msgs('th-b1')), inWork = JSON.stringify(await h.msgs(w.thread))
  expect(inWork).toContain('TRA-LOI-VIEC')
  expect(inWork).not.toContain('TRA-LOI-CHAT')
  expect(inChat).toContain('TRA-LOI-CHAT')
  expect(inChat).not.toContain('TRA-LOI-VIEC')
  const seenBy = (text: string) => JSON.stringify(h.mock.requests.find((r) => r.lastUserText === text)?.messages)
  expect(seenBy('việc nhanh')).not.toContain('chat chậm')
})

test('Dừng phiên chat không đụng phiên việc nền, và ngược lại', async () => {
  const w = await work()
  h.mock.script({ when: said('chat dừng'), delayMs: 30000, reply: { text: 'không tới' } })
  h.mock.script({ when: said('việc tiếp'), delayMs: 5000, reply: { text: 'xong việc' } })
  const c = await h.priv('b1', 'chat dừng'), j = await sendWork(w, 'việc tiếp')
  await h.until(() => ['chat dừng', 'việc tiếp'].every((t) => h.mock.requests.some((r) => r.lastUserText === t)))
  await h.rt.supervisor.cancel(privateSession('b1'), { stop: true })
  await h.until(async () => (await h.statusOf(c)) === 'cancelled')
  await h.done(j)

  h.mock.script({ when: said('chat tiếp'), delayMs: 5000, reply: { text: 'xong chat' } })
  h.mock.script({ when: said('việc dừng'), delayMs: 30000, reply: { text: 'không tới' } })
  const c2 = await h.priv('b1', 'chat tiếp'), j2 = await sendWork(w, 'việc dừng')
  await h.until(() => ['chat tiếp', 'việc dừng'].every((t) => h.mock.requests.some((r) => r.lastUserText === t)))
  await h.rt.supervisor.cancel(w.key, { stop: true })
  await h.until(async () => (await h.statusOf(j2)) === 'cancelled')
  await h.done(c2)
})
