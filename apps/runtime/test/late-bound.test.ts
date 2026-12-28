import { expect, test } from 'vitest'
import { LateBound } from '../src/computers/late-bound.ts'

test('gọi trước khi gán thì chờ, không văng lỗi', async () => {
  const b = new LateBound<{ verify(): boolean }>()
  const p = b.get().then((m) => m.verify())
  b.set({ verify: () => true })
  await expect(p).resolves.toBe(true)
  await expect(b.get().then((m) => m.verify())).resolves.toBe(true)
})
