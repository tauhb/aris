import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomBytes } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { loadWidgetChannel, schema } from '@aris/db'
import { startHarness } from './harness.ts'
import { connectWidget, updateWidget } from '../src/internal.ts'
import { publicApp } from '../src/server.ts'
import { enqueue, insertMessage } from '../src/store.ts'
import { visitorHash } from '../src/widget/visitor.ts'

let h: Awaited<ReturnType<typeof startHarness>>, key: string, base: string
const tok = () => randomBytes(32).toString('base64url')
let app: ReturnType<typeof publicApp>
const req = (path: string, init: RequestInit & { visitor?: string; ip?: string } = {}) =>
  app.request(`${base}${path}`, { ...init, headers: { 'content-type': 'application/json', origin: h.d.env.publicUrl, ...(init.visitor ? { 'x-aris-visitor': init.visitor } : {}), ...(init.ip ? { 'x-forwarded-for': init.ip } : {}) } })
const post = (path: string, v: string, body: unknown, ip?: string) => req(path, { method: 'POST', visitor: v, body: JSON.stringify(body), ...(ip ? { ip } : {}) })

beforeAll(async () => {
  h = await startHarness()
  key = (await connectWidget(h.d, { orgId: 'o1', spaceId: 's1', ownerId: 'lan', botId: 'b1', name: 'Website', origins: ['https://an-phat.vn'] })).publicKey
  base = `/w/${key}`
  app = publicApp(h.d)
})
afterAll(async () => { await h.close() })

/** Khách mở phiên, nhắn một tin; trả mã khách và id tin bot đã gửi trả lời. */
async function visitorWithBotReply(text = 'Dạ được ạ.') {
  const v = tok(), hash = visitorHash(v)
  await post('/session', v, {})
  await post('/messages', v, { text: 'xin chào', clientNonce: 'a' })
  const ch = (await loadWidgetChannel(h.d.sys, key))!
  const th = await h.thread(hash)
  const id = await h.db.transaction(async (tx) => {
    const m = await insertMessage(tx, h.master, { ch, threadId: th.id, direction: 'out', sender: 'bot', text, at: new Date() })
    await enqueue(tx, ch, m!, new Date())
    await tx.update(schema.channelOutbox).set({ state: 'sent' }).where(eq(schema.channelOutbox.messageId, m!))
    return m!
  })
  return { v, hash, id, ch, th }
}
const ratingRows = (hash: string) => h.db.select().from(schema.botRating).where(eq(schema.botRating.rater, `visitor:${hash}`))

describe('widget: khách chấm câu trả lời', () => {
  it('khách chấm 👎 kèm góp ý tin bot của mình; lịch sử trả rating', async () => {
    const { v, hash, id } = await visitorWithBotReply()
    const r = await post(`/messages/${id}/feedback`, v, { value: -1, comment: '  Sai giá  ' })
    expect(r.status).toBe(200)
    expect(await r.json()).toEqual({ rating: { value: -1, comment: 'Sai giá' } })
    expect(await ratingRows(hash)).toHaveLength(1)
    const hist = await (await req('/messages', { visitor: v })).json() as { items: Array<{ id: string; rating?: number }> }
    expect(hist.items.find((i) => i.id === id)?.rating).toBe(-1)
    // khách B: lịch sử của B không có điểm của A; B chấm tin của B thì điểm của A giữ nguyên
    const b = await visitorWithBotReply('của B')
    const histB = await (await req('/messages', { visitor: b.v })).json() as { items: Array<{ id: string; rating?: number }> }
    expect(histB.items.map((i) => i.id)).not.toContain(id)
    expect(histB.items.find((i) => i.id === b.id)?.rating).toBeUndefined()
    expect((await post(`/messages/${b.id}/feedback`, b.v, { value: 1 })).status).toBe(200)
    const histA = await (await req('/messages', { visitor: v })).json() as { items: Array<{ id: string; rating?: number }> }
    expect(histA.items.find((i) => i.id === id)?.rating).toBe(-1)
    expect(histA.items.find((i) => i.id === b.id)).toBeUndefined()
    expect((await ratingRows(hash)).map((r) => r.value)).toEqual([-1])
    // đổi sang 👍: góp ý bị bỏ dù có gửi kèm
    const up = await post(`/messages/${id}/feedback`, v, { value: 1, comment: 'bỏ qua' })
    expect(await up.json()).toEqual({ rating: { value: 1, comment: null } })
    // gỡ
    const off = await post(`/messages/${id}/feedback`, v, { value: null })
    expect(await off.json()).toEqual({ rating: null })
    expect(await ratingRows(hash)).toHaveLength(0)
    const hist2 = await (await req('/messages', { visitor: v })).json() as { items: Array<{ id: string; rating?: number }> }
    expect(hist2.items.find((i) => i.id === id)?.rating).toBeUndefined()
  })

  it('tin không đánh giá được (không tìm ra bot): 404, không phải 500', async () => {
    const { v, id, th } = await visitorWithBotReply()
    await h.db.update(schema.channelThread).set({ botId: null }).where(eq(schema.channelThread.id, th.id))
    const r = await post(`/messages/${id}/feedback`, v, { value: 1 })
    expect(r.status).toBe(404)
  })

  it('body sai: 400; góp ý quá dài: 400', async () => {
    const { v, id } = await visitorWithBotReply()
    expect((await post(`/messages/${id}/feedback`, v, { value: 5 })).status).toBe(400)
    expect((await post(`/messages/${id}/feedback`, v, {})).status).toBe(400)
    expect((await post(`/messages/${id}/feedback`, v, { value: -1, comment: 'x'.repeat(2001) })).status).toBe(400)
  })

  it('chấm tin của khách khác 404; tin của khách, nháp: 404; widget tắt ratings 403; quá nhanh 429', async () => {
    const a = await visitorWithBotReply('của A')
    const b = tok()
    await post('/session', b, {})
    expect((await post(`/messages/${a.id}/feedback`, b, { value: 1 })).status).toBe(404)
    expect((await post('/messages/khong-co/feedback', a.v, { value: 1 })).status).toBe(404)
    // tin của chính khách (in/contact) không chấm được
    const [mine] = await h.db.select({ id: schema.channelMessage.id }).from(schema.channelMessage).where(and(eq(schema.channelMessage.threadId, a.th.id), eq(schema.channelMessage.sender, 'contact')))
    expect((await post(`/messages/${mine!.id}/feedback`, a.v, { value: 1 })).status).toBe(404)
    // tin bot nháp
    const draft = await h.db.transaction((tx) => insertMessage(tx, h.master, { ch: a.ch, threadId: a.th.id, direction: 'out', sender: 'bot', text: 'nháp', draft: true, at: new Date() }))
    expect((await post(`/messages/${draft}/feedback`, a.v, { value: 1 })).status).toBe(404)
    expect(await ratingRows(visitorHash(b))).toHaveLength(0)

    await updateWidget(h.d, { channelId: a.ch.id, actorId: 'lan', widget: { ...a.ch.widget!, ratings: false } })
    const off = await post(`/messages/${a.id}/feedback`, a.v, { value: 1 })
    expect(off.status).toBe(403)
    expect(await off.json()).toMatchObject({ error: 'Widget này không nhận đánh giá' })
    expect(((await (await req('/config', { visitor: a.v })).json()) as { ratings: boolean }).ratings).toBe(false)
    await updateWidget(h.d, { channelId: a.ch.id, actorId: 'lan', widget: { ...a.ch.widget!, ratings: true } })

    // trần 30 lần/phút theo IP
    const ip = '203.0.113.77'
    let last = 0
    for (let i = 0; i < 31; i++) last = (await post(`/messages/${a.id}/feedback`, a.v, { value: i % 2 ? 1 : -1 }, ip)).status
    expect(last).toBe(429)
  })

  it('công tắc Chăm sóc khách tắt: feedback 503 như các POST khác', async () => {
    const { v, id } = await visitorWithBotReply()
    const orig = h.d.features
    h.d.features = { on: async () => false } as never
    try { expect((await post(`/messages/${id}/feedback`, v, { value: 1 })).status).toBe(503) } finally { h.d.features = orig }
  })

  it('config trả ratings true khi jsonb cũ thiếu trường', async () => {
    const ch = (await loadWidgetChannel(h.d.sys, key))!
    const { ratings: _r, ...old } = ch.widget!
    void _r
    await h.db.update(schema.channel).set({ widget: old as never }).where(eq(schema.channel.id, ch.id))
    try {
      const c = await (await req('/config', { visitor: tok() })).json() as { ratings: boolean }
      expect(c.ratings).toBe(true)
      const a = await visitorWithBotReply()
      expect((await post(`/messages/${a.id}/feedback`, a.v, { value: 1 })).status).toBe(200)
    } finally {
      await h.db.update(schema.channel).set({ widget: ch.widget as never }).where(eq(schema.channel.id, ch.id))
    }
  })
})
