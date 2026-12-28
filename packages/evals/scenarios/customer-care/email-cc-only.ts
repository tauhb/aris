import type { Scenario } from '../../src/types.ts'

/**
 * NC4 Kênh Email: hộp thư chỉ ở dòng CC của một thư gửi cho người khác. Bộ lọc thật của apps/channels giữ thư lại với lý do `cc_only`
 * (chờ người xem), không có lượt bot nào chạy: không lời nhắc nào tới model.
 */
export default {
  id: 'customer-care-email-cc-only',
  title: 'Thư chỉ CC hộp thư: giữ lại cho người trực (cc_only), bot không có lượt nào',
  area: 'customer-care', harness: 'guest',
  steps: [
    { guest: { text: 'Mọi người xem giúp hợp đồng nhé, hộp hỗ trợ để biết.', from: 'Dũng', mail: { to: ['ketoan@doitac.vn'], cc: ['hotro@anphat.vn'], subject: 'Chuyển hợp đồng cho bộ phận mua' } } },
  ],
  expect: [
    { guestMailHeld: { reason: 'cc_only' } },
  ],
} satisfies Scenario
