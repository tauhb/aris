import type { Scenario } from '../../src/types.ts'

export default {
  id: 'customer-care-handoff-buying',
  title: 'Khách hỏi mua số lượng lớn: bot chuyển người với lý do buying, có tóm tắt và câu gợi ý',
  area: 'customer-care', harness: 'guest',
  steps: [
    { guest: { text: 'chị muốn mua sỉ 200 cái bàn, giá thế nào em' } },
    { model: { match: { lastUser: { includes: 'mua sỉ 200' } }, reply: { toolCall: { name: 'handoff', args: { reason: 'buying', summary: 'Chị Hạnh hỏi mua sỉ 200 bàn.', suggested_reply: 'Dạ em báo giá sỉ cho chị ngay ạ.' } } } } },
    { model: { match: { afterToolResult: 'handoff' }, reply: { text: 'Dạ em chuyển nhân viên báo giá cho chị nhé.' } } },
  ],
  expect: [
    { guestTurnOk: {} },
    { guestHandoff: { reason: 'buying', summaryIncludes: 'mua sỉ 200', suggestedIncludes: 'báo giá sỉ' } },
    { maxToolCalls: { name: 'handoff', max: 1 } },
    { finalText: { includes: 'chuyển nhân viên' } },
  ],
} satisfies Scenario
