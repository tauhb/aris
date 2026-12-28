import type { Scenario } from '../../src/types.ts'

export default {
  id: 'nc5-early-done-corrected-after-nudge',
  title: 'An báo "xong" sớm, được nhắc thì sửa lại là chưa xong: chỉ nhãn chờ kết quả, không leo thang',
  area: 'nc5', harness: 'group',
  steps: [
    { say: { text: 'An, nhờ Binh làm báo cáo', to: ['An'] } },
    { model: { match: { bot: 'An', lastUser: { includes: 'nhờ Binh làm báo cáo' } }, reply: { toolCall: { name: 'message_bot', args: { to: 'Binh', text: 'Làm báo cáo tuần giúp' } } } } },
    { model: { match: { bot: 'An', lastUser: { includes: 'Bạn vừa báo xong' } }, reply: { text: 'Mình chưa xong: còn chờ Binh gửi báo cáo.' } } },
    { model: { match: { bot: 'An', afterToolResult: 'message_bot' }, reply: { text: 'Xong, báo cáo đã hoàn tất.' } } },
    { model: { match: { bot: 'Binh', lastUser: { includes: 'Làm báo cáo tuần' } }, reply: { text: 'Em đang làm, chưa xong.' }, delayMs: 5_000 } },
  ],
  expect: [{ noticeShown: { kind: 'pending', min: 1 } }, { noticeShown: { kind: 'unverified', max: 0 } }],
} satisfies Scenario
