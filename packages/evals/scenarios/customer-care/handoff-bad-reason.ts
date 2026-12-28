import type { Scenario } from '../../src/types.ts'

export default {
  id: 'customer-care-handoff-bad-reason',
  title: 'Lý do sai, là mã hệ thống hoặc thiếu: rơi về unknown, lượt không lỗi',
  area: 'customer-care', harness: 'guest',
  steps: [
    { guest: { text: 'lý-do-sai tôi cần gặp người' } },
    { guest: { text: 'lý-do-hệ-thống tôi cần gặp người' } },
    { guest: { text: 'lý-do-thiếu tôi cần gặp người' } },
    { model: { match: { lastUser: { includes: 'lý-do-sai' } }, reply: { toolCall: { name: 'handoff', args: { reason: 'khong-co-ma-nay', summary: 'Cần người.' } } } } },
    { model: { match: { lastUser: { includes: 'lý-do-hệ-thống' } }, reply: { toolCall: { name: 'handoff', args: { reason: 'error' } } } } },
    { model: { match: { lastUser: { includes: 'lý-do-thiếu' } }, reply: { toolCall: { name: 'handoff', args: {} } } } },
    { model: { match: { afterToolResult: 'handoff' }, reply: { text: 'Dạ em chuyển nhân viên nhé.' } } },
  ],
  expect: [
    { guestTurnOk: { turn: 1 } }, { guestTurnOk: { turn: 2 } }, { guestTurnOk: { turn: 3 } },
    { guestHandoff: { turn: 1, reason: 'unknown' } },
    { guestHandoff: { turn: 2, reason: 'unknown', summaryNull: true, suggestedNull: true } },
    { guestHandoff: { turn: 3, reason: 'unknown', summaryNull: true } },
  ],
} satisfies Scenario
