import type { Scenario } from '../../src/types.ts'

export default {
  id: 'nc5-circuit-breaker-locks-chain',
  title: 'Sau khi một chuỗi bị ngắt vì lặp, lời giao khác trong chuỗi cũng bị từ chối',
  area: 'nc5', harness: 'group',
  setup: { groupBots: ['Chi'] },
  steps: [
    { say: { text: 'An, giao việc báo cáo', to: ['An'] } },
    // Request 1 của An: giao Binh (đạt). Request 2 (sau kết quả tool): giao lại đúng câu đó (ngắt: repeat).
    // Request 3 (sau lỗi ngắt): giao Chi một việc khác hẳn trong cùng chuỗi (ngắt: breaker). Request 4: kết thúc bằng chữ.
    { model: { match: { bot: 'An', lastUser: { includes: 'giao việc báo cáo' } }, reply: { toolCall: { name: 'message_bot', args: { to: 'Binh', text: 'Làm báo cáo tuần giúp mình' } } } } },
    { model: { match: { bot: 'An', nth: 2 }, reply: { toolCall: { name: 'message_bot', args: { to: 'Binh', text: 'Làm báo cáo tuần giúp mình' } } } } },
    { model: { match: { bot: 'An', nth: 3 }, reply: { toolCall: { name: 'message_bot', args: { to: 'Chi', text: 'Hãy soạn bản tóm tắt cuộc họp sáng nay' } } } } },
    { model: { match: { bot: 'An', nth: 4 }, reply: { text: 'Mình dừng lại và báo bạn.' } } },
    { model: { match: { bot: 'Binh' }, reply: { text: 'Đã nhận.' }, delayMs: 3_000 } },
  ],
  expect: [{ chainStopped: { reason: 'repeat' } }, { chainStopped: { reason: 'breaker' } }],
} satisfies Scenario
