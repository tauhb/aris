import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, expect, test } from 'vitest'
import { startFakeTelegram } from '../src/fake-telegram.ts'

const got: Array<{ path: string; body: { message?: { message_id: number; from: { is_bot: boolean } } } }> = []
const hook = createServer((req, res) => { const cs: Buffer[] = []; req.on('data', (c: Buffer) => cs.push(c)); req.on('end', () => { got.push({ path: req.url ?? '', body: JSON.parse(Buffer.concat(cs).toString('utf8')) }); res.end('{}') }) })
afterAll(() => new Promise<void>((r) => hook.close(() => r())))

test('hai bot cùng nhóm: cùng message_id tới cả hai; bot bật privacy chỉ nhận tin nhắc/trả lời nó; tin gửi ghi tên bot', async () => {
  await new Promise<void>((r) => hook.listen(0, '127.0.0.1', () => r()))
  const base = `http://127.0.0.1:${(hook.address() as AddressInfo).port}`
  const tg = await startFakeTelegram({ username: 'mai_anphat_bot', name: 'Mai' })
  tg.addBot({ token: '7000000002:AAE-gia-e2e-token-khong-dung-that-0002', username: 'tin_anphat_bot', name: 'Tín', id: 7000000002, privacy: true })
  const call = (token: string, method: string, body: unknown) => fetch(`${tg.url}/bot${token}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json()) as Promise<{ result?: unknown }>
  await call(tg.token, 'setWebhook', { url: `${base}/mai`, secret_token: 's1' })
  await call('7000000002:AAE-gia-e2e-token-khong-dung-that-0002', 'setWebhook', { url: `${base}/tin`, secret_token: 's2' })
  expect((await call('7000000002:AAE-gia-e2e-token-khong-dung-that-0002', 'getMe', {})).result).toMatchObject({ username: 'tin_anphat_bot', first_name: 'Tín' })
  await tg.addToGroup({ chatId: -100777, title: 'Khách sỉ An Phát' })
  await tg.addBotToGroup('tin_anphat_bot', { chatId: -100777, title: 'Khách sỉ An Phát' })
  got.length = 0
  await tg.groupMsgAll({ chatId: -100777, title: 'Khách sỉ An Phát', fromId: 901, name: 'Anh Quân', text: 'giá sỉ?', messageId: 55 })
  expect(got.map((g) => [g.path, g.body.message?.message_id])).toEqual([['/mai', 55]])
  got.length = 0
  await tg.groupMsgAll({ chatId: -100777, title: 'Khách sỉ An Phát', fromId: 901, name: 'Anh Quân', text: 'máy lỗi', mentions: ['tin_anphat_bot'], messageId: 56 })
  expect(got.map((g) => [g.path, g.body.message?.message_id]).sort()).toEqual([['/mai', 56], ['/tin', 56]])
  await call('7000000002:AAE-gia-e2e-token-khong-dung-that-0002', 'sendMessage', { chat_id: -100777, text: 'Dạ em xem' })
  expect(tg.sent.at(-1)).toEqual({ method: 'sendMessage', chatId: '-100777', text: 'Dạ em xem', bot: 'tin_anphat_bot' })
  await tg.close()
})
