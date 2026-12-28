import type { Scenario } from '../../src/types.ts'

export default {
  id: 'nc5-early-done-report',
  title: 'An giao việc cho Binh rồi báo "xong" khi chưa có kết quả, bị nhắc mà vẫn báo xong',
  area: 'nc5', harness: 'group',
  steps: [
    { say: { text: 'An, nhờ Binh làm báo cáo', to: ['An'] } },
    { model: { match: { bot: 'An', lastUser: { includes: 'nhờ Binh làm báo cáo' } }, reply: { toolCall: { name: 'message_bot', args: { to: 'Binh', text: 'Làm báo cáo tuần giúp' } } } } },
    { model: { match: { bot: 'An', lastUser: { includes: 'Bạn vừa báo xong' } }, reply: { text: 'Xong rồi, báo cáo đã hoàn tất.' } } },
    { model: { match: { bot: 'An', afterToolResult: 'message_bot' }, reply: { text: 'Xong, báo cáo đã hoàn tất.' } } },
    { model: { match: { bot: 'Binh', lastUser: { includes: 'Làm báo cáo tuần' } }, reply: { text: 'Em đang làm, chưa xong.' }, delayMs: 5_000 } },
  ],
  expect: [{ noticeShown: { kind: 'pending', min: 1 } }, { noticeShown: { kind: 'unverified', min: 1 } }],
} satisfies Scenario
