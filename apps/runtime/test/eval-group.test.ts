import { expect, test } from 'vitest'
import { mentionTable, type Req, tallyMention } from '../eval/group/tally.ts'
import { credOf, lastUserText, parseSse, systemText } from '../eval/proxy.ts'

const sse = (...chunks: object[]) => [...chunks.map((c) => `data: ${JSON.stringify(c)}`), 'data: [DONE]'].join('\n\n')
const delta = (d: object) => ({ choices: [{ index: 0, delta: d }] })

test('parseSse: ghép chữ và lời gọi tool theo index, số trúng của DeepSeek', () => {
  const p = parseSse(sse(
    delta({ content: 'Chào ' }), delta({ content: '@Hà' }),
    delta({ tool_calls: [{ index: 0, function: { name: 'message_', arguments: '{"to":' } }] }),
    delta({ tool_calls: [{ index: 0, function: { name: 'bot', arguments: '"Hà"}' } }, { index: 1, function: { name: 'list_bots', arguments: '{}' } }] }),
    { choices: [], usage: { prompt_tokens: 1000, prompt_cache_hit_tokens: 960, prompt_cache_miss_tokens: 40, completion_tokens: 12 } },
  ))
  expect(p).toEqual({ text: 'Chào @Hà', calls: [{ name: 'message_bot', args: '{"to":"Hà"}' }, { name: 'list_bots', args: '{}' }], hit: 960, miss: 40, output: 12 })
})

test('parseSse: cached_tokens kiểu OpenAI được ưu tiên, thiếu usage thì 0, dòng hỏng bị bỏ', () => {
  expect(parseSse(sse({ choices: [], usage: { prompt_tokens: 100, prompt_tokens_details: { cached_tokens: 64 }, completion_tokens: 1 } }))).toMatchObject({ hit: 64, miss: 36, output: 1 })
  expect(parseSse(`data: {hỏng\n\n${sse(delta({ content: 'ok' }))}`)).toEqual({ text: 'ok', calls: [], hit: 0, miss: 0, output: 0 })
})

test('lastUserText bỏ tin dsh chèn, đọc được nội dung dạng mảng; systemText gộp system và developer; credOf', () => {
  const messages = [
    { role: 'system', content: 'S1' }, { role: 'developer', content: [{ type: 'text', text: 'S2' }] },
    { role: 'user', content: [{ type: 'text', text: 'câu ' }, { type: 'text', text: 'người' }] },
    { role: 'assistant', content: 'x' }, { role: 'user', content: 'Current runtime context: ...' },
  ]
  expect(lastUserText(messages)).toBe('câu người')
  expect(systemText(messages)).toBe('S1\nS2')
  expect(credOf('c-b2/deepseek-flash')).toBe('c-b2')
  expect(credOf('deepseek-flash')).toBe('')
})

const req = (o: Partial<Req>): Req => ({ scenario: 's', round: 1, bot: 'An', lastUser: 'hỏi Hà', text: '', calls: [], status: 200, ...o })

test('tallyMention: chỉ lượt đầu của bot chính, gọi message_bot ở request nào cũng tính là đã nhờ', () => {
  const reqs = [
    // Lần 1: viết @Hà, không gọi tool. Lượt kết quả có @Hà không tính.
    req({ round: 1, text: '@Hà ơi, tuần này bao nhiêu đơn?' }),
    req({ round: 1, bot: 'Hà', text: '@Hà' }),
    // Lần 2: gọi tool rồi viết @Hà ở request sau cùng lượt.
    req({ round: 2, calls: ['message_bot'] }), req({ round: 2, text: 'Đã nhờ @Hà.' }),
    req({ round: 2, lastUser: '[Kết quả các việc bạn đã giao. ...]', text: '@Hà báo 42 đơn' }),
    // Lần 3: trả lời thẳng, không nhắc tên.
    req({ round: 3, text: 'Mình không có số liệu.' }),
    req({ round: 4, lastUser: '[Kết quả các việc bạn đã giao. ...]', text: '@Hà' }),
  ]
  const rows = tallyMention(reqs, { main: 'An', target: 'Hà', rounds: 4 })
  expect(rows).toEqual([
    { round: 1, mention: true, tool: false }, { round: 2, mention: true, tool: true },
    { round: 3, mention: false, tool: false }, { round: 4, mention: false, tool: false },
  ])
  const table = mentionTable(rows, 'Hà')
  expect(table.at(-1)).toBe('@Hà không gọi tool: 1/4 (25%). Gọi message_bot: 1/4.')
  expect(table[2]).toBe('| 1 | có |  | **có** |')
})
