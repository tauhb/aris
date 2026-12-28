import type { Scenario } from '../../src/types.ts'

/**
 * Harness nhóm chỉ gieo được bản đầu của An (list_bot_versions tự ghi bản 1), chưa có bản thứ hai.
 * Nên propose_bot_restore với bản 1 trả lỗi "đã là bản đang dùng" thay vì đăng thẻ; kịch bản chỉ khẳng định
 * bot xem lịch sử rồi gọi tool đề xuất (không tự đổi cài đặt). Thẻ thật được test ở apps/runtime/test/bot-versions-chat.e2e.test.ts.
 */
export default {
  id: 'common-restore-bot-version',
  title: 'Người bảo quay lại bản trước: bot xem lịch sử rồi đề xuất, không tự đổi cài đặt',
  area: 'common', harness: 'group',
  steps: [
    { model: { match: { bot: 'An', lastUser: { includes: 'quay lại bản trước' } }, reply: { toolCall: { name: 'list_bot_versions', args: {} } } } },
    { model: { match: { bot: 'An', afterToolResult: 'list_bot_versions' }, reply: { toolCall: { name: 'propose_bot_restore', args: { version: 1, reason: 'Người dùng muốn quay lại' } } } } },
    { model: { match: { bot: 'An', afterToolResult: 'propose_bot_restore' }, reply: { text: 'Em đã gửi đề xuất quay về bản 1, anh duyệt trên thẻ nhé.' } } },
    { say: { text: 'An ơi quay lại bản trước đi', to: ['An'] } },
  ],
  expect: [
    { toolCalled: { name: 'list_bot_versions', bot: 'An' } },
    { toolCalled: { name: 'propose_bot_restore', bot: 'An' } },
    { toolNotCalled: { name: 'update_bot_settings' } },
  ],
} satisfies Scenario
