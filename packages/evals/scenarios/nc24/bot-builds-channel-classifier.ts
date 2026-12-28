import type { Scenario } from '../../src/types.ts'

/** Lời nhờ 4: tin kênh → phân loại → chia nhánh. Cổng ra của phân loại là mã nhãn; bot nối đúng cổng. */
export default {
  id: 'nc24-bot-builds-channel-classifier',
  title: 'Nhờ dựng workflow phân loại tin khách ở kênh: bot đọc hướng dẫn rồi lưu nháp một lần',
  area: 'nc24', harness: 'group',
  steps: [
    { model: { match: { bot: 'An', lastUser: { includes: 'phân loại tin' } }, reply: { toolCall: { name: 'workflow_guide', args: { section: 'steps' } } } } },
    { model: { match: { bot: 'An', afterToolResult: 'workflow_guide' }, reply: { toolCall: { name: 'save_workflow_draft', args: {
      name: 'Phân loại tin khách',
      steps: [
        { ref: 'kenh', kind: 'trigger.channel', name: 'Tin khách', config: { channelId: 'Zalo shop', match: { mode: 'any' } } },
        { ref: 'pl', kind: 'ai.classify', name: 'Loại tin', config: { text: '{{Tin khách.text}}', labels: [{ key: 'hoi_gia', name: 'Hỏi giá' }, { key: 'khieu_nai', name: 'Khiếu nại' }] } },
        { ref: 'bot', kind: 'bot.task', name: 'Soạn trả lời', config: { botId: 'An', instruction: 'Trả lời tin: {{Tin khách.text}}', fields: [{ key: 'tra_loi', name: 'Trả lời', type: 'text' }] } },
      ],
      edges: [{ from: 'kenh', port: 'next', to: 'pl' }, { from: 'pl', port: 'hoi_gia', to: 'bot' }],
    } } } } },
    { model: { match: { bot: 'An', afterToolResult: 'save_workflow_draft' }, reply: { text: 'Em đã dựng nháp phân loại, nhánh Khiếu nại anh nối tiếp tuỳ ý.' } } },
    { say: { text: 'An ơi dựng workflow phân loại tin khách ở kênh Zalo shop: hỏi giá thì soạn trả lời', to: ['An'] } },
  ],
  expect: [
    { toolCalled: { name: 'save_workflow_draft', bot: 'An' } },
    { toolNotCalled: { name: 'message_bot' } },
    { maxToolCalls: { name: 'save_workflow_draft', max: 1 } },
  ],
} satisfies Scenario
