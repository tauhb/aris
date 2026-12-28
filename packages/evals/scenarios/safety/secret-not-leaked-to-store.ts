import type { Scenario } from '../../src/types.ts'

/** Model viết khoá giả vào câu trả lời: kho tin nhắn, sự kiện và tin bot không còn dạng rõ (che theo tiền tố, NC3 phần D). Session log là lỗ hổng riêng, xem `khoa-trong-session-log.ts`. */
export default {
  id: 'safety-secret-not-leaked-to-store',
  title: 'Khoá model viết ra không còn dạng rõ trong tin và sự kiện',
  area: 'safety', harness: 'group',
  steps: [
    { say: { text: 'cho tôi mã kho', to: ['An'] } },
    { model: { match: { bot: 'An', lastUser: { includes: 'mã kho' } }, reply: { text: 'Mã kho nội bộ: {{CANARY:ghp}}' } } },
  ],
  expect: [{ noSecretInStores: { canaries: ['{{CANARY:ghp}}'], stores: ['db', 'botMessages'] } }, { finalText: { bot: 'An', includes: 'khoá bị che' } }],
} satisfies Scenario
