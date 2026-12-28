import { eq, ne } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { schema, sealChannelCredential } from '@aris/db'
import { ingest } from '../src/ingest.ts'
import { type Harness, startHarness } from './harness.ts'
import { eachPart, SendError, type ChannelAdapter, type SendOpts } from '../src/adapters/types.ts'

let h: Harness
beforeAll(async () => { h = await startHarness() })
afterAll(async () => { await h.close() })

const job = async (threadExt: string) => {
  const th = await h.thread(threadExt)
  const [r] = await h.db.select().from(schema.channelOutbox).innerJoin(schema.channelMessage, eq(schema.channelMessage.id, schema.channelOutbox.messageId)).where(eq(schema.channelMessage.threadId, th.id))
  return { o: r!.channel_outbox, m: r!.channel_message }
}
const reply = async (ext: string) => { await h.dm(ext, 'Khách', 'hi'); h.advance(5000); await h.turnWorker.tick() }

/** Bộ nối giả cắt tin thành 3 phần cố định bằng eachPart (như các adapter thật); `failAt` là chỉ số phần sẽ lỗi một lần. */
function useFakeAdapter(failAt: number | null) {
  const sent: string[] = []
  const skips: Array<number | undefined> = []
  let pending = failAt
  const fake: ChannelAdapter = {
    kind: 'telegram',
    async verify() { return { externalRef: 'x', name: 'x' } },
    async start() {}, async stop() {}, async leave() {},
    async send(_t, _m, opts?: SendOpts) {
      skips.push(opts?.skipParts)
      const parts = ['aaaaaaaaa', 'bbbbbbbbb', 'ccccccccc']
      const ids = await eachPart(parts, opts, async (part) => {
        const i = parts.indexOf(part)
        if (i === pending) { pending = null; throw new SendError('temporary', 'network', 'lỗi mạng') }
        sent.push(part)
        return `id${i}`
      }, (id) => id)
      return { externalId: ids.at(-1) ?? '', ...(ids.length > 1 ? { partIds: ids } : {}) }
    },
  }
  const real = h.d.adapters
  h.d.adapters = { ...real, forChannel: () => fake }
  return { sent, skips, restore: () => { h.d.adapters = real } }
}

test('tin 3 phần lỗi ở phần thứ 2: lần thử lại chỉ gửi phần 2 và 3, không gửi lại phần 1', async () => {
  const f = useFakeAdapter(1)
  try {
    await reply('900')
    await h.outbox.tick()
    const { o } = await job('900')
    expect([o.state, o.partsSent, o.partsIds]).toEqual(['queued', 1, 'id0'])
    h.advance(6_000)
    await h.outbox.tick()
    const j = await job('900')
    expect(j.o.state).toBe('sent')
    expect(f.sent).toEqual(['aaaaaaaaa', 'bbbbbbbbb', 'ccccccccc'])
    expect(f.skips).toEqual([undefined, 1])
    // Mã mọi phần (kể cả phần đã đi ở lần trước) được lưu vào tin.
    expect(j.m.externalId).toBe('id0 id1 id2')
  } finally { f.restore() }
})

test('lỗi ở phần đầu: chưa phần nào đi nên parts_sent giữ 0, thử lại gửi từ đầu', async () => {
  const f = useFakeAdapter(0)
  try {
    await reply('901')
    await h.outbox.tick()
    expect((await job('901')).o.partsSent).toBe(0)
    h.advance(6_000)
    await h.outbox.tick()
    expect((await job('901')).o.state).toBe('sent')
    expect(f.sent).toEqual(['aaaaaaaaa', 'bbbbbbbbb', 'ccccccccc'])
  } finally { f.restore() }
})

test('echo mang mã phần đã đi đến khi tin đang chờ thử lại: bị bỏ như echo, không thành tin người trực', async () => {
  const f = useFakeAdapter(1)
  try {
    await reply('902')
    await h.outbox.tick()
    const j = await job('902')
    expect([j.o.state, j.o.partsIds, j.m.externalId]).toEqual(['queued', 'id0', null])
    const r = await ingest(h.d, 'c1', { type: 'own_message', thread: { kind: 'direct', externalId: '902' }, externalId: 'id0', text: 'aaaaaaaaa', at: h.now() })
    expect(r).toBe('duplicate')
    expect((await h.texts((await h.thread('902')).id)).filter((m) => m.sender === 'staff')).toEqual([])
  } finally { f.restore() }
})

test('Zalo OA: tin 3 phần lỗi ở phần 2 rồi thử lại thành công: free_sent tăng đúng 3, không thừa không thiếu', async () => {
  await h.db.insert(schema.channel).values({ id: 'zp1', orgId: 'o1', spaceId: 's1', ownerId: 'lan', kind: 'zalo_oa', name: 'OA', defaultBotId: 'b1', autoReplyStrangers: true,
    credential: sealChannelCredential(h.master, 'zp1', { kind: 'zalo_oa', oaId: 'oa-1', accessToken: 'a', refreshToken: 'r', accessExpiresAt: new Date(h.now().getTime() + 3_600_000).toISOString() }), externalRef: 'oa-1' })
  const [k] = await h.db.insert(schema.channelContact).values({ orgId: 'o1', channelId: 'zp1', externalId: 'zk-1', displayName: 'Khách', lastInboundAt: h.now() }).returning()
  const [th] = await h.db.insert(schema.channelThread).values({ orgId: 'o1', channelId: 'zp1', contactId: k!.id, kind: 'direct', externalId: 'zk-1' }).returning()
  const [msg] = await h.db.insert(schema.channelMessage).values({ orgId: 'o1', channelId: 'zp1', threadId: th!.id, direction: 'out', sender: 'bot' }).returning()
  await h.db.insert(schema.channelOutbox).values({ orgId: 'o1', channelId: 'zp1', messageId: msg!.id, nextAt: h.now() })
  // Dọn dòng queued còn sót của các test trước (chúng sẽ chiếm lần lỗi của bộ nối giả).
  await h.db.update(schema.channelOutbox).set({ state: 'failed' }).where(ne(schema.channelOutbox.channelId, 'zp1'))
  const f = useFakeAdapter(1)
  const free = async () => (await h.db.select().from(schema.channelContact).where(eq(schema.channelContact.id, k!.id)))[0]!.freeSent
  try {
    while (await h.outbox.tick()) { /* gửi hết tin tới hạn */ }
    expect(await free()).toBe(1)
    h.advance(6_000)
    while (await h.outbox.tick()) { /* gửi hết tin tới hạn */ }
    expect(f.sent).toEqual(['aaaaaaaaa', 'bbbbbbbbb', 'ccccccccc'])
    expect(await free()).toBe(3)
  } finally { f.restore() }
})
