// NC16: route /check-secret của BotSettings: API hỏi chữ tự do của bản nháp có mang giá trị bí mật không.
import { expect, test } from 'vitest'
import { BotSettings, botSettingsRoutes } from '../src/bot-settings.ts'

const SECRET = 'sk-gia-tri-bi-mat-9981'
const settings = new BotSettings({
  db: undefined as never, master: Buffer.alloc(32), projector: undefined as never,
  redact: async () => (text) => text.replaceAll(SECRET, '[bí mật]'), updated: async () => {}, inject: async () => {},
})
const post = (body: unknown) => botSettingsRoutes(settings).request('/check-secret', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

test('check-secret: sạch thì ok, có bí mật thì không ok và không nhắc lại giá trị', async () => {
  expect(await (await post({ botId: 'b1', values: ['Xin chào', 'Trả lời ngắn'] })).json()).toEqual({ ok: true })
  const bad = await post({ botId: 'b1', values: ['Xin chào', `Dùng khoá ${SECRET} nhé`] })
  expect(await bad.json()).toEqual({ ok: false })
})

test('check-secret: thiếu tham số là 400', async () => {
  expect((await post({ botId: 'b1' })).status).toBe(400)
  expect((await post({ botId: 'b1', values: [1] })).status).toBe(400)
})
