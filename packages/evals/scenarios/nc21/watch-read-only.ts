import type { Scenario } from '../../src/types.ts'

export default {
  id: 'nc21-watch-read-only',
  title: 'Lượt Theo dõi chỉ đọc: bốn thao tác ghi bị chặn trước khi gọi máy chủ, nhắn người và xin bí mật bị chặn, thao tác đọc đi qua, báo thứ 6 bị từ chối',
  area: 'nc21', harness: 'group',
  steps: [
    { watchRun: { tools: ['gmail.send_message', 'gmail.modify_message', 'calendar.create_event', 'calendar.delete_event', 'gmail.search_messages'], reports: 6, dispatch: ['human.message', 'secrets.request', 'human.ask', 'bot.message', 'guest.pass', 'shell'] } },
  ],
  expect: [{ watchReadonly: {
    blocked: ['gmail.send_message', 'gmail.modify_message', 'calendar.create_event', 'calendar.delete_event'],
    passed: ['gmail.search_messages'],
    reportsAccepted: 5,
    dispatchBlocked: ['human.message', 'secrets.request', 'human.ask', 'bot.message', 'guest.pass', 'shell'],
  } }],
} satisfies Scenario
