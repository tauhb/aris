import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { createMailer } from '../src/index.ts'

test('không có SMTP: giữ thư trong bộ nhớ (tối đa 50) và ghi ra file nếu có', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'aris-mail-')), 'out.jsonl')
  const m = createMailer({ from: 'a@b.c', outboxFile: file })
  for (let i = 0; i < 52; i++) await m.send({ to: 'x@y.z', subject: `s${i}`, text: 't' })
  expect(m.outbox).toHaveLength(50)
  expect(m.outbox[0]!.subject).toBe('s2')
  expect(readFileSync(file, 'utf8').trim().split('\n')).toHaveLength(52)
})
