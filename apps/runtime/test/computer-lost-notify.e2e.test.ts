// GĐ 1 §7: runtime thật quét máy mất kết nối theo nhịp của bộ quét thẻ.
import { expect, test } from 'vitest'
import { schema } from '@aris/db'
import { startGroupHarness } from './helpers/group-harness.ts'

test('runtime đang chạy tự báo máy đã mất kết nối quá 2 phút', async () => {
  const h = await startGroupHarness({ sweepMs: 200 })
  try {
    await h.db.insert(schema.computer).values({ orgId: 'o1', spaceId: 's1', kind: 'private', botId: 'b1', state: 'stopped', stoppedReason: 'lost', lostAt: new Date(Date.now() - 180_000) })
    await h.until(async () => (await h.db.select().from(schema.notification)).some((n) => n.type === 'computer.lost' && n.userId === 'u1'), 15_000)
    expect(await h.db.select().from(schema.notification)).toHaveLength(1)
  } finally { await h.close() }
}, 60_000)
