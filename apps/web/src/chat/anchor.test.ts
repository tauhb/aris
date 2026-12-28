import { expect, test } from 'vitest'
import type { Message } from '@aris/contracts'
import { type Gap, openAnchor } from './anchor.ts'

const msg = (seq: number): Message => ({ id: `m${seq}`, seq } as unknown as Message)
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => msg(a + i))

test('N3: minLoaded đọc lại sau await; khoảng hở do lượt khác thêm trong lúc chờ không bị ghi đè', async () => {
  let messages = [msg(500)]
  let gaps: Gap[] = []
  const io = {
    // Trong lúc chờ trang quanh seq, một lượt khác đã gộp tin 300..400 và ghi một khoảng hở {400, 500}.
    around: async () => { messages = [...range(300, 400), ...messages]; gaps = [{ afterSeq: 400, beforeSeq: 500 }]; return { messages: range(49, 51) } },
    before: async () => ({ messages: [] as Message[] }),
    merge: (p: { messages: Message[] }) => { messages = [...p.messages, ...messages].sort((a, b) => a.seq - b.seq) },
  }
  const r = await openAnchor(io, { id: 'm50', seq: 50, messages: () => messages, gaps: () => gaps, setGaps: (g) => { gaps = g }, stopped: () => false })
  expect(r).toBe('found')
  expect(gaps).toContainEqual({ afterSeq: 400, beforeSeq: 500 })
  expect(gaps).toContainEqual({ afterSeq: 51, beforeSeq: 300 })
})

test('N3: lấp khoảng hở nhỏ dùng gaps mới nhất (swap), không ghi đè khoảng hở khác', async () => {
  let messages = [msg(400), msg(500)]
  let gaps: Gap[] = []
  const io = {
    around: async () => ({ messages: range(299, 301) }),
    before: async () => { gaps = [...gaps, { afterSeq: 600, beforeSeq: 700 }]; return { messages: range(302, 399) } },
    merge: (p: { messages: Message[] }) => { messages = [...p.messages, ...messages].sort((a, b) => a.seq - b.seq) },
  }
  await openAnchor(io, { id: 'm300', seq: 300, messages: () => messages, gaps: () => gaps, setGaps: (g) => { gaps = g }, stopped: () => false })
  expect(gaps).toEqual([{ afterSeq: 600, beforeSeq: 700 }])
})
