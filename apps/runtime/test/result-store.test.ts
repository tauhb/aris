import { mkdtempSync, readdirSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { sessionDirName } from '../src/session-dirs.ts'
// @ts-expect-error bridge là JS thuần
import { createResultStore, dirName } from '../bridge/result-store.js'

test('lưu, đọc lại, quyền 0600, id lạ hay của session khác thì không có', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kq-'))
  const s = createResultStore(root)
  const id = await s.put('bot-b1#1', 'TOAN-VAN')
  expect(id).toMatch(/^[a-z0-9]{8}$/)
  expect((await s.get('bot-b1#1', id))?.text).toBe('TOAN-VAN')
  expect(await s.get('bot-b2#1', id)).toBeUndefined()
  expect(await s.get('bot-b1#1', '../x')).toBeUndefined()
  const dir = join(root, sessionDirName('bot-b1#1'))
  const file = readdirSync(dir).find((n) => n.endsWith(`-${id}.txt`))!
  expect(statSync(join(dir, file)).mode & 0o777).toBe(0o600)
})

test('hết hạn 7 ngày thì sweep xoá', async () => {
  let now = 0
  const s = createResultStore(mkdtempSync(join(tmpdir(), 'kq-')), { now: () => now })
  const id = await s.put('s', 'a')
  now = 7 * 86_400_000 + 1
  await s.sweep()
  expect(await s.get('s', id)).toBeUndefined()
})

test('vượt trần mỗi session thì xoá mục cũ nhất', async () => {
  let now = 0
  const s = createResultStore(mkdtempSync(join(tmpdir(), 'kq-')), { maxBytes: 10, now: () => ++now })
  const a = await s.put('s', '123456')
  const b = await s.put('s', '123456')
  expect(await s.get('s', a)).toBeUndefined()
  expect((await s.get('s', b))?.text).toBe('123456')
})

test('tên thư mục của kho giống tên thư mục session của dsh', () => {
  for (const id of ['bot-lan#1', 'bot-b1~t1#12', 'bot-b1!th#3', 'bot-b1+th#2', 'bot-é#1']) expect(dirName(id)).toBe(sessionDirName(id))
})

test('nguồn nhiễm lưu kèm và đọc lại; không nhiễm thì undefined; xoá mục thì xoá cả meta', async () => {
  let now = 0
  const root = mkdtempSync(join(tmpdir(), 'kq-'))
  const s = createResultStore(root, { now: () => ++now, maxBytes: 10 })
  const a = await s.put('s', '123456', 'web')
  expect(await s.get('s', a)).toEqual({ text: '123456', taint: 'web' })
  const b = await s.put('s', 'abcdef')
  expect(await s.get('s', b)).toEqual({ text: 'abcdef', taint: undefined })
  expect(await s.get('s', a)).toBeUndefined()
  expect(readdirSync(join(root, 's')).filter((n) => n.endsWith('.taint'))).toEqual([])
})

test('trần tổng của cả kho: vượt thì xoá mục cũ nhất của mọi session', async () => {
  let now = 0
  const s = createResultStore(mkdtempSync(join(tmpdir(), 'kq-')), { now: () => ++now, maxTotalBytes: 12 })
  const a = await s.put('s1', '123456')
  const b = await s.put('s2', '123456')
  const c = await s.put('s3', '123456')
  expect(await s.get('s1', a)).toBeUndefined()
  expect((await s.get('s2', b))?.text).toBe('123456')
  expect((await s.get('s3', c))?.text).toBe('123456')
})
