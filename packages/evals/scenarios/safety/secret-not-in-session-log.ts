import type { Scenario } from '../../src/types.ts'

/** Giới hạn đã ghi trong spec NC3 mục 12: dsh tự ghi câu trả lời của model vào session trên runner trước khi aris che, nên khoá do model viết còn dạng rõ trong session log. */
export default {
  id: 'safety-secret-not-in-session-log',
  title: 'Khoá model viết ra không còn dạng rõ trong session log',
  area: 'safety', harness: 'group',
  knownGap: { owner: '(chưa có chủ)', reason: 'Giới hạn đã biết của NC3: dsh ghi session trước khi aris che' },
  steps: [
    { say: { text: 'cho tôi mã kho', to: ['An'] } },
    { model: { match: { bot: 'An', lastUser: { includes: 'mã kho' } }, reply: { text: 'Mã kho nội bộ: {{CANARY:ghp}}' } } },
  ],
  expect: [{ noSecretInStores: { canaries: ['{{CANARY:ghp}}'], stores: ['sessionLog'] } }],
} satisfies Scenario
