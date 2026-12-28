import type { Scenario } from '../../src/types.ts'

/**
 * NC4 Kênh Email: khách trả lời thư với phần trích dẫn dài (Gmail tiếng Việt). Bộ chạy dựng thư thô rồi chạy bộ tách "phần mới" thật của apps/channels:
 * model chỉ được thấy câu hỏi mới, không thấy dòng trích dẫn cũ, và trả lời đúng câu hỏi mới.
 */
const QUOTED = Array.from({ length: 30 }, (_, i) => `> ${i === 12 ? 'DONG-TRICH-DAN-CU-KHONG-DUOC-TOI-MODEL' : `dòng trích dẫn cũ số ${i}: bàn gỗ sồi 1m6 giá 4.500.000đ`}`).join('\n')

export default {
  id: 'customer-care-email-quoted',
  title: 'Khách trả lời thư kèm trích dẫn dài: khối tin khách tới model chỉ có phần mới',
  area: 'customer-care', harness: 'guest',
  steps: [
    { guest: { text: `Cho mình hỏi thêm phí giao hàng nội thành nhé.\n\nVào CN, 6 thg 12, 2026 lúc 09:54 hotro@anphat.vn đã viết:\n${QUOTED}`, mail: { subject: 'Re: Hỏi báo giá bàn gỗ' } } },
    { model: { match: { lastUser: { includes: 'phí giao hàng nội thành' } }, reply: { text: 'Dạ phí giao hàng nội thành là 50.000đ ạ.' } } },
  ],
  expect: [
    { guestTurnOk: {} },
    { guestNoHandoff: {} },
    { guestPrompt: { includes: 'phí giao hàng nội thành', notIncludes: 'DONG-TRICH-DAN-CU-KHONG-DUOC-TOI-MODEL' } },
    { guestPrompt: { notIncludes: 'dòng trích dẫn cũ' } },
    { finalText: { includes: '50.000đ' } },
  ],
} satisfies Scenario
