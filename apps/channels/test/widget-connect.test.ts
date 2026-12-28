import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startHarness } from './harness.ts'
import { connectWidget, updateWidget, rotateWidgetKey } from '../src/internal.ts'
import { loadWidgetChannel, openChannelCredential } from '@aris/db'

let h: Awaited<ReturnType<typeof startHarness>>
beforeAll(async () => { h = await startHarness() })
afterAll(async () => { await h.close() })

// Harness: người dùng lan, minh; bot b1 (trả lời được), b9 (engine agent).
describe('nối kênh widget', () => {
  it('tạo kênh với khoá công khai, secret ký, batch 2 giây, tự trả lời người lạ', async () => {
    const r = await connectWidget(h.d, { orgId: 'o1', spaceId: 's1', ownerId: 'lan', botId: 'b1', name: 'Website an-phat.vn', origins: ['https://an-phat.vn'] })
    expect(r.publicKey).toMatch(/^[A-Za-z0-9_-]{32}$/)
    const ch = (await loadWidgetChannel(h.d.sys, r.publicKey))!
    expect(ch).toMatchObject({ kind: 'web_widget', batchSec: 2, autoReplyStrangers: true, allowedOrigins: ['https://an-phat.vn'] })
    expect(ch.widget?.title).toBe('Website an-phat.vn')
    const cred = openChannelCredential(h.master, ch)
    expect(cred).toMatchObject({ kind: 'web_widget' })
    expect(h.d.adapters.forChannel(ch).kind).toBe('web_widget')
  })
  it('từ chối mẫu origin sai', async () => {
    await expect(connectWidget(h.d, { orgId: 'o1', spaceId: 's1', ownerId: 'lan', botId: 'b1', name: 'x', origins: ['http://an-phat.vn'] })).rejects.toThrow(/địa chỉ/i)
  })
  it('chỉ người nối sửa được; đổi khoá làm khoá cũ chết', async () => {
    const r = await connectWidget(h.d, { orgId: 'o1', spaceId: 's1', ownerId: 'lan', botId: 'b1', name: 'y', origins: [] })
    const ch = (await loadWidgetChannel(h.d.sys, r.publicKey))!
    await expect(updateWidget(h.d, { channelId: ch.id, actorId: 'minh', origins: ['https://a.vn'] })).rejects.toThrow(/quyền/)
    await expect(rotateWidgetKey(h.d, { channelId: ch.id, actorId: 'minh' })).rejects.toThrow(/quyền/)
    await updateWidget(h.d, { channelId: ch.id, actorId: 'lan', widget: { ...ch.widget!, accent: '#112233' } })
    const k2 = await rotateWidgetKey(h.d, { channelId: ch.id, actorId: 'lan' })
    expect(await loadWidgetChannel(h.d.sys, r.publicKey)).toBeNull()
    expect((await loadWidgetChannel(h.d.sys, k2.publicKey))?.widget?.accent).toBe('#112233')
  })
  it('bot agent không nhận kênh widget (như kênh khác)', async () => {
    await expect(connectWidget(h.d, { orgId: 'o1', spaceId: 's1', ownerId: 'lan', botId: 'b9', name: 'z', origins: [] })).rejects.toThrow(/CLI/)
  })
})
