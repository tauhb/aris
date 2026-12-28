// Route nội bộ nhận khoá phiên (riêng hoặc nhóm) qua asSession; khoá sai trả 400 và không chạm Supervisor.
import { expect, test, vi } from 'vitest'
import { internalApp } from '../src/internal-api.ts'
import type { Supervisor } from '../src/supervisor.ts'

function setup() {
  const sup = { promptFromApi: vi.fn(async () => {}), cancel: vi.fn(async () => ({})) }
  const app = internalApp(sup as unknown as Supervisor, 'bi-mat')
  const post = (path: string, body: unknown) => app.request(`/internal/${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-aris-internal': 'bi-mat' }, body: JSON.stringify(body) })
  return { sup, post }
}

test('khoá phiên nhóm được nhận ở prompt và cancel', async () => {
  const { sup, post } = setup()
  expect((await post('prompt', { botId: 'b1~t1', runId: 'r1', text: 'x', mode: 'followup' })).status).toBe(202)
  expect(sup.promptFromApi).toHaveBeenCalledWith(expect.objectContaining({ botId: 'b1~t1' }))
  expect((await post('cancel', { botId: 'b1~t1', stop: true })).status).toBe(200)
  expect(sup.cancel).toHaveBeenCalledWith('b1~t1', { stop: true })
})

test('cancel: phạm vi cả bot chỉ đi qua khi client gửi all: true; khoá riêng của người khác được nhận', async () => {
  const { sup, post } = setup()
  expect((await post('cancel', { botId: 'b1', stop: true, all: true })).status).toBe(200)
  expect(sup.cancel).toHaveBeenLastCalledWith('b1', { stop: true, all: true })
  expect((await post('cancel', { botId: 'b1+th9', stop: true })).status).toBe(200)
  expect(sup.cancel).toHaveBeenLastCalledWith('b1+th9', { stop: true })
  // Giá trị lạ của all không mở phạm vi cả bot.
  expect((await post('cancel', { botId: 'b1', all: 'yes' })).status).toBe(200)
  expect(sup.cancel).toHaveBeenLastCalledWith('b1', { stop: false })
})

test('khoá sai hoặc rỗng trả 400 và không chạm Supervisor', async () => {
  const { sup, post } = setup()
  for (const botId of ['a~b~c', '', 'b1~', '~t1', null, 7, undefined]) {
    for (const path of ['prompt', 'cancel']) {
      const r = await post(path, { botId, runId: 'r1', text: 'x', mode: 'followup' })
      expect(r.status, `${path} ${JSON.stringify(botId)}`).toBe(400)
      expect(await r.json()).toMatchObject({ code: 'BAD_PARAMS' })
    }
  }
  expect(sup.promptFromApi).not.toHaveBeenCalled()
  expect(sup.cancel).not.toHaveBeenCalled()
})

test('guest/purge: chỉ cặp id hợp lệ tới hook; thân sai trả 400', async () => {
  const guestPurge = vi.fn(async (refs: Array<{ botId: string; threadId: string }>) => ({ removed: refs.length }))
  const app = internalApp({} as unknown as Supervisor, 'bi-mat', { guestPurge })
  const post = (body: unknown) => app.request('/internal/guest/purge', { method: 'POST', headers: { 'content-type': 'application/json', 'x-aris-internal': 'bi-mat' }, body: JSON.stringify(body) })
  const r = await post({ sessions: [{ botId: 'b1', threadId: 't1' }, { botId: 'b1', threadId: '../x' }, { botId: 7, threadId: 't2' }] })
  expect(await r.json()).toEqual({ ok: true, removed: 1 })
  expect(guestPurge).toHaveBeenCalledWith([{ botId: 'b1', threadId: 't1' }])
  expect((await post({})).status).toBe(400)
})

test('kb/search (NC6): chuyển tới hook, cắt câu tìm 1.000 ký tự; thân sai trả 400', async () => {
  const kbSearch = vi.fn(async () => ({ hits: [{ chunkId: 'c1' }], reranked: null }))
  const app = internalApp({} as unknown as Supervisor, 'bi-mat', { kbSearch })
  const post = (body: unknown) => app.request('/internal/kb/search', { method: 'POST', headers: { 'content-type': 'application/json', 'x-aris-internal': 'bi-mat' }, body: JSON.stringify(body) })
  const r = await post({ orgId: 'o1', collectionIds: ['k1'], query: 'x'.repeat(1500), limit: 3, userId: 'u1', spaceId: 's1' })
  expect(await r.json()).toEqual({ hits: [{ chunkId: 'c1' }], reranked: null })
  expect(kbSearch).toHaveBeenCalledWith({ orgId: 'o1', collectionIds: ['k1'], query: 'x'.repeat(1000), limit: 3, userId: 'u1', spaceId: 's1' })
  expect((await post({ orgId: 'o1', query: 'x' })).status).toBe(400)
  await post({ orgId: 'o1', collectionIds: ['k1'], query: 'x', filter: { titleLike: ['sổ tay'], updatedAfter: '2026-01-31' } })
  expect(kbSearch).toHaveBeenLastCalledWith({ orgId: 'o1', collectionIds: ['k1'], query: 'x', limit: undefined, filter: { titleLike: ['so tay'], updatedAfter: '2026-01-31' } })
  expect((await post({ orgId: 'o1', collectionIds: ['k1'], query: 'x', filter: { updatedAfter: '31/01/2026' } })).status).toBe(400)
})

test('kb/probe (NC6): chuyển tới hook; thân sai trả 400; không có hook thì báo không gọi được', async () => {
  const kbProbe = vi.fn(async () => ({ ok: true, dims: 1024, ms: 5 }))
  const app = internalApp({} as unknown as Supervisor, 'bi-mat', { kbProbe })
  const post = (a: typeof app, body: unknown) => a.request('/internal/kb/probe', { method: 'POST', headers: { 'content-type': 'application/json', 'x-aris-internal': 'bi-mat' }, body: JSON.stringify(body) })
  expect(await (await post(app, { orgId: 'o1', credentialId: 'c1', model: 'emb' })).json()).toEqual({ ok: true, dims: 1024, ms: 5 })
  expect(kbProbe).toHaveBeenCalledWith({ orgId: 'o1', credentialId: 'c1', model: 'emb' })
  expect((await post(app, { orgId: 'o1', credentialId: 'c1' })).status).toBe(400)
  const bare = internalApp({} as unknown as Supervisor, 'bi-mat')
  expect(await (await post(bare, { orgId: 'o1', credentialId: 'c1', model: 'emb' })).json()).toEqual({ ok: false, message: 'Không gọi được model embedding.' })
})
