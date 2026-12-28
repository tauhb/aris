import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'
import { loadReplays, verifyReplay } from '../src/replay.ts'

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'replays')
test('mọi tệp phát lại trong repo đã duyệt, băm khớp, không rò rỉ', () => {
  for (const r of loadReplays(dir)) expect(verifyReplay(r), r.name).toEqual([])
})
