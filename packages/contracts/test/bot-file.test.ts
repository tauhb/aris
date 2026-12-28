import { expect, test } from 'vitest'
import { botFileName, parseBotFile } from '../src/bot-file.ts'

const good = {
  format: 'aris.bot', version: 1, exportedAt: '2026-11-06T10:00:00.000Z',
  bot: { name: 'Tín', mascot: 'aris', description: 'Đối soát', instructions: 'Theo dõi công nợ.', thinking: null, approvalMode: 'ask', disabledTools: [] },
  models: [{ provider: 'api.deepseek.com', model: 'deepseek-chat' }],
  skills: [{ name: 'doi-soat', description: 'Đối soát', content: '# Đối soát' }],
  routines: [{ name: 'Tin sáng', schedule: { kind: 'schedule', every: 'day', at: '07:00' }, instruction: 'Tóm tắt', timezone: 'Asia/Ho_Chi_Minh', notify: 'always' }],
}

test('đọc được tệp đúng, memory tuỳ chọn', () => {
  expect(parseBotFile(JSON.stringify(good))).toMatchObject({ ok: true })
  expect(parseBotFile(JSON.stringify({ ...good, memory: [{ text: 'Ghi chú' }] }))).toMatchObject({ ok: true })
})

test.each([
  ['không phải JSON', '{', 'Tệp không phải JSON hợp lệ.'],
  ['sai format', JSON.stringify({ ...good, format: 'khac' }), 'Đây không phải tệp bot của aris.'],
  ['sai version', JSON.stringify({ ...good, version: 2 }), 'Tệp bot bản 2 chưa đọc được, aris đọc bản 1.'],
  ['trường lạ', JSON.stringify({ ...good, bot: { ...good.bot, apiKey: 'sk-1' } }), 'Tệp bot không đúng định dạng ở trường bot.'],
  ['skill tên có dấu', JSON.stringify({ ...good, skills: [{ ...good.skills[0], name: 'Đối soát' }] }), 'Tệp bot không đúng định dạng ở trường skills.0.name.'],
  ['quá 1 MB', JSON.stringify({ ...good, bot: { ...good.bot, instructions: 'x'.repeat(1_100_000) } }), 'Tệp quá 1 MB.'],
])('%s', (_n, text, error) => {
  expect(parseBotFile(text)).toEqual({ ok: false, error })
})

test('tên tệp không dấu', () => {
  expect(botFileName('Tín')).toBe('tin.aris.json')
  expect(botFileName('Đối soát công nợ')).toBe('doi-soat-cong-no.aris.json')
  expect(botFileName('***')).toBe('bot.aris.json')
})

test('mức "Chỉ việc rủi ro" đọc được; giá trị lạ bị từ chối', () => {
  expect(parseBotFile(JSON.stringify({ ...good, bot: { ...good.bot, approvalMode: 'risky' } }))).toMatchObject({ ok: true })
  expect(parseBotFile(JSON.stringify({ ...good, bot: { ...good.bot, approvalMode: 'risk' } }))).toMatchObject({ ok: false })
})
