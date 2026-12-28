// NC16: TestSessions không đệm kết quả "không phải phiên thử" (khoá rác không làm phình bộ nhớ); phiên thử thật vẫn được đệm.
import { beforeEach, expect, test, vi } from 'vitest'

const readTestThread = vi.fn()
vi.mock('@aris/db', async (orig) => ({ ...(await orig<object>()), readTestThread: (...a: unknown[]) => readTestThread(...a) }))

import { TestSessions } from '../src/bot-test/spec-source.ts'

const row = { botId: 'b1', purpose: 'run', spec: {}, skillOverrides: {}, autoDeny: true }
const mk = () => new TestSessions({ db: {} as never, master: Buffer.alloc(32) })

beforeEach(() => readTestThread.mockReset())

test('kết quả null không được đệm: tra lại mỗi lần, bộ đệm không lớn lên', async () => {
  readTestThread.mockResolvedValue(null)
  const s = mk()
  for (let i = 0; i < 50; i++) expect(await s.get(`b1+rac${i}`)).toBeNull()
  expect(readTestThread).toHaveBeenCalledTimes(50)
  expect(await s.get('b1+rac0')).toBeNull()
  expect(readTestThread).toHaveBeenCalledTimes(51)
  expect((s as unknown as { cache: Map<string, unknown> }).cache.size).toBe(0)
})

test('thread của bot khác cũng là null, không đệm', async () => {
  readTestThread.mockResolvedValue({ ...row, botId: 'b2' })
  const s = mk()
  expect(await s.get('b1+t1')).toBeNull()
  expect(await s.get('b1+t1')).toBeNull()
  expect(readTestThread).toHaveBeenCalledTimes(2)
})

test('phiên thử thật được đệm; drop thì tra lại', async () => {
  readTestThread.mockResolvedValue(row)
  const s = mk()
  expect(await s.get('b1+t1')).toMatchObject({ threadId: 't1', botId: 'b1' })
  expect(await s.get('b1+t1')).toMatchObject({ threadId: 't1' })
  expect(readTestThread).toHaveBeenCalledTimes(1)
  s.drop('b1+t1')
  await s.get('b1+t1')
  expect(readTestThread).toHaveBeenCalledTimes(2)
})
