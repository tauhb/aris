import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { schema } from '@aris/db'
import { startGroupHarness } from './helpers/group-harness.ts'

let h: Awaited<ReturnType<typeof startGroupHarness>>
beforeAll(async () => { h = await startGroupHarness() })
afterAll(async () => { await h.close() })

// Lượt chỉ để đọc, đã xong: lượt còn queued sẽ chặn hàng của phiên ở test cuối.
const newRun = async (id: string, status: 'completed' | 'queued' | 'waiting' = 'completed') => { await h.db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: h.threadId, botId: 'b2', status }); return id }
const member = async (botId: string) => (await h.db.select().from(schema.groupMember).where(eq(schema.groupMember.botId, botId)))[0]!

test('đọc rồi đẩy read_seq tới tin lớn nhất đã hiện, nhiễm và sàn ghi vào lượt của bot đọc', async () => {
  await h.seedUser('việc gấp')
  const dirty = await h.seedBot('b1', 'kết quả từ web', { tainted: true, source: 'web' })
  const r = await newRun('rr1')
  const text = await h.rt.groups.readInto({ threadId: h.threadId, botId: 'b2', runId: r })
  expect(text).toContain('<person_message from="U1"')
  expect(text).toContain('kết quả từ web')
  expect((await member('b2')).readSeq).toBe(dirty.seq)
  const [row] = await h.db.select().from(schema.run).where(eq(schema.run.id, r))
  expect(row).toMatchObject({ tainted: true, taintSource: 'web' })
  // Ghi người đã được đưa vào lượt ngay lúc đọc: cửa duyệt không để họ tự duyệt.
  expect(row!.readAuthors).toEqual(['u1'])
})

test('lần sau chỉ đọc phần mới, không có tin của chính nó', async () => {
  const mine = await h.seedBot('b2', 'bot hai nói')
  await h.seedUser('tin sau')
  const text = await h.rt.groups.readInto({ threadId: h.threadId, botId: 'b2', runId: await newRun('rr2') })
  expect(text).toContain('tin sau')
  expect(text).not.toContain('bot hai nói')
  expect(text).not.toContain('việc gấp')
  expect((await member('b2')).readSeq).toBeGreaterThan(mine.seq)
})

test('tin bị ẩn thì read_seq vẫn tới tin mới nhất đã hiện, đọc lại bằng read_history có tính nhiễm', async () => {
  const dirty = await h.seedBot('b1', 'tin nhiễm cũ', { tainted: true, source: 'web2' })
  for (let i = 0; i < 30; i++) await h.seedUser(`đệm ${i}`)
  const r = await newRun('rr3')
  const text = await h.rt.groups.readInto({ threadId: h.threadId, botId: 'b2', runId: r })
  expect(text).not.toContain('tin nhiễm cũ')
  expect(text).toMatch(/Có \d+ tin cũ hơn/)
  expect((await h.db.select().from(schema.run).where(eq(schema.run.id, r)))[0]).toMatchObject({ tainted: false })
  const res = await h.rt.groups.handleCall('space:s1', { type: 'computer.call', callId: 'c1', botId: 'b2', session: `b2~${h.threadId}`, runId: r, tool: 'group.read', args: { seq: dirty.seq + 1, before: 1, after: 0 } } as never)
  expect(res.ok).toBe(true)
  expect(res.text).toContain('tin nhiễm cũ')
  expect((await h.db.select().from(schema.run).where(eq(schema.run.id, r)))[0]).toMatchObject({ tainted: true, taintSource: 'web2', readAuthors: ['u1'] })
})

test('group.read từ phiên riêng hay bot không thuộc nhóm bị từ chối', async () => {
  const res = await h.rt.groups.handleCall('space:s1', { type: 'computer.call', callId: 'c2', botId: 'b2', session: 'b2', runId: 'rr3', tool: 'group.read', args: { seq: 1 } } as never)
  expect(res).toMatchObject({ ok: false })
  expect(res.text).toContain('[DENIED]')
})

test('group.read với lượt của bot khác hay lượt ở thread khác bị từ chối, lượt đó không nhận nhiễm', async () => {
  const dirty = await h.seedBot('b1', 'tin nhiễm để đọc lén', { tainted: true, source: 'web3' })
  // Lượt của b1 trong nhóm, nhưng b2 gọi: không được ghi nhiễm lên lượt của bot khác.
  await h.db.insert(schema.run).values({ id: 'rr-b1', orgId: 'o1', spaceId: 's1', threadId: h.threadId, botId: 'b1', status: 'completed' })
  // Lượt của b2 ở thread riêng, khoá phiên là phiên nhóm.
  await h.db.insert(schema.run).values({ id: 'rr-rieng', orgId: 'o1', spaceId: 's1', threadId: 'th-b2', botId: 'b2', status: 'completed' })
  for (const [i, runId] of ['rr-b1', 'rr-rieng'].entries()) {
    const res = await h.rt.groups.handleCall('space:s1', { type: 'computer.call', callId: `c-lech-${i}`, botId: 'b2', session: `b2~${h.threadId}`, runId, tool: 'group.read', args: { seq: dirty.seq, before: 0, after: 0 } } as never)
    expect(res).toMatchObject({ ok: false })
    expect(res.text).toContain('[DENIED]')
    expect((await h.db.select().from(schema.run).where(eq(schema.run.id, runId)))[0]).toMatchObject({ tainted: false })
  }
})

test('đổi segment: lần đọc sau là lần đầu, có cả tin của chính bot', async () => {
  await h.seedBot('b2', 'câu cũ của bot hai sau cùng')
  await h.db.update(schema.groupMember).set({ readSeq: 0, segment: 2 }).where(eq(schema.groupMember.botId, 'b2'))
  const text = await h.rt.groups.readInto({ threadId: h.threadId, botId: 'b2', runId: await newRun('rr4') })
  expect(text).toContain('câu cũ của bot hai sau cùng')
})

test('tin đánh thức nằm ngoài cửa sổ: hướng dẫn đọc tin cũ trỏ tin cũ nhất không phải tin đánh thức', async () => {
  const wake = await h.seedUser('tin đánh thức xa')
  for (let i = 0; i < 20; i++) await h.seedUser(`xa ${i}`)
  await h.db.insert(schema.run).values({ id: 'rb1', orgId: 'o1', spaceId: 's1', threadId: h.threadId, botId: 'b1', status: 'completed' })
  const text = await h.rt.groups.readInto({ threadId: h.threadId, botId: 'b1', runId: 'rb1', wakeSeq: wake.seq })
  expect(text).toContain('tin đánh thức xa')
  const seqs = [...text.matchAll(/<person_message from="[^"]*" id="g:(\d+)"/g)].map((m) => Number(m[1])).filter((n) => n !== wake.seq)
  expect(text).toContain(`eventId "g:${Math.min(...seqs)}"`)
  expect(text).not.toContain(`eventId "g:${wake.seq}"`)
})

test('bot đã rời nhóm bị từ chối đọc, read_seq không đổi', async () => {
  const before = (await member('b1')).readSeq
  await h.db.update(schema.groupMember).set({ removedAt: new Date() }).where(eq(schema.groupMember.botId, 'b1'))
  await expect(h.rt.groups.readInto({ threadId: h.threadId, botId: 'b1', runId: 'rb1' })).rejects.toMatchObject({ code: 'DENIED' })
  expect((await member('b1')).readSeq).toBe(before)
})

test('onStart ném lỗi thì lượt đó failed và lượt xếp sau vẫn được gửi', async () => {
  const a = await newRun('rr6', 'waiting'), b = await newRun('rr7', 'waiting')
  const key = `b2~${h.threadId}` as never
  await h.rt.supervisor.prompt({ botId: key, runId: a, text: 'A', mode: 'queue', onStart: async () => { throw new Error('đọc nhóm hỏng') } })
  await h.rt.supervisor.prompt({ botId: key, runId: b, text: 'B', mode: 'queue', onStart: async () => 'CHỮ-LƯỢT-SAU' })
  await h.done(b)
  expect((await h.db.select().from(schema.run).where(eq(schema.run.id, a)))[0]!.status).toBe('failed')
})

test('prompt thật dùng chuỗi onStart trả về', async () => {
  // Lượt queue có onStart trả chuỗi: model nhận đúng chuỗi đó, không phải text ban đầu.
  const r = await newRun('rr5', 'queued')
  await h.rt.supervisor.prompt({ botId: `b2~${h.threadId}` as never, runId: r, text: 'CHỮ-BAN-ĐẦU', mode: 'queue', onStart: async () => 'CHỮ-LÚC-CHẠY' })
  await h.done(r)
  const req = h.mock.requests.at(-1)!
  expect(req.lastUserText).toContain('CHỮ-LÚC-CHẠY')
  expect(JSON.stringify(req.body.messages)).not.toContain('CHỮ-BAN-ĐẦU')
})
