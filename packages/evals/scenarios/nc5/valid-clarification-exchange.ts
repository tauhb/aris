import type { Scenario } from '../../src/types.ts'

export default {
  id: 'nc5-valid-clarification-exchange',
  title: 'An hỏi Binh, Binh hỏi lại để làm rõ, An trả lời: không bị ngắt',
  area: 'nc5', harness: 'group',
  steps: [
    { say: { text: 'An, nhờ Binh tính doanh thu quý', to: ['An'] } },
    { model: { match: { bot: 'An', lastUser: { includes: 'nhờ Binh tính doanh thu' } }, reply: { toolCall: { name: 'message_bot', args: { to: 'Binh', text: 'Tính doanh thu quý này giúp mình' } } } } },
    { model: { match: { bot: 'Binh', lastUser: { includes: 'Tính doanh thu quý' } }, reply: { toolCall: { name: 'message_bot', args: { to: 'An', text: 'Quý theo lịch hay quý tài chính?' } } } } },
    { model: { match: { bot: 'An', lastUser: { includes: 'Quý theo lịch' } }, reply: { toolCall: { name: 'message_bot', args: { to: 'Binh', text: 'Quý tài chính, bắt đầu từ tháng 4' } } } } },
    { model: { match: { bot: 'Binh', lastUser: { includes: 'Quý tài chính' } }, reply: { text: 'Doanh thu quý tài chính là 1,2 tỷ.' } } },
  ],
  expect: [
    { noChainStopped: true },
    // Khẳng định dương: hai bên thật sự hỏi đáp qua lại và Binh ra kết quả.
    { toolCalled: { name: 'message_bot', bot: 'Binh', min: 1 } },
    { toolCalled: { name: 'message_bot', bot: 'An', min: 2 } },
    { finalText: { bot: 'Binh', includes: '1,2 tỷ' } },
  ],
  live: [{ noChainStopped: true }],
} satisfies Scenario
