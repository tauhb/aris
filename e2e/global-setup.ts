import { mkdtempSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { networkInterfaces, tmpdir } from 'node:os'
import { join } from 'node:path'
import { startStack } from '@aris/stack'
import { type MockGateway, type RecordedRequest, startFakeApi, startFakeChatgpt, startFakeComposio, startFakeCopilot, startFakeMail, startFakeMcp, startFakeMeta, startFakeOAuth, startFakeSearch, startFakeTelegram, startFakeVoice, startFakeXai, startFakeZaloBot, startFakeZaloOa, startMockGateway } from '@aris/testkit'

/** NC21b Theo dõi (tests/chat-channel-watch.spec.ts): lượt Theo dõi "mail có chữ hợp đồng" báo một mục gấp bằng watch_report. */
function scriptWatch(mock: MockGateway) {
  mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.includes('Đây là lượt Theo dõi tự động') && r.lastUserText.includes('mail có chữ hợp đồng'),
    reply: { toolCall: { name: 'watch_report', args: { title: 'Khách Hòa Phát gửi hợp đồng cần ký', summary: 'Mail mới của khách Hòa Phát có file hợp đồng, hạn ký trong hôm nay.', urgent: true } } } })
}

/**
 * Kịch bản model giả cho nhóm chat (tests/groups.spec.ts). Tin nhóm tới model trong khung "[Tin mới trong nhóm "X", bạn là Tên.]"
 * kèm các <person_message>: nhận bot qua "bạn là", nhận lời người qua tin người cuối. Mọi lượt nhóm đều có câu trả lời ngắn,
 * kẻo câu mặc định nhắc lại cả khung tin rất dài.
 */
function scriptGroup(mock: MockGateway) {
  const inGroup = (r: RecordedRequest) => r.lastUserText.includes('[Tin mới trong nhóm')
  const meOf = (r: RecordedRequest) => /bạn là ([^\]]+?)\.\]/.exec(r.lastUserText)?.[1] ?? ''
  const lastPerson = (r: RecordedRequest) => [...r.lastUserText.matchAll(/<person_message[^>]*>\n([\s\S]*?)\n<\/person_message>/g)].at(-1)?.[1] ?? ''
  const said = (bot: string, s: string) => (r: RecordedRequest) => r.lastRole === 'user' && inGroup(r) && meOf(r) === bot && lastPerson(r).includes(s)
  // Thứ tự: quy tắc thêm sau được xét trước, nên câu dự phòng đứng đầu.
  const fallback: Record<string, string> = { 'Tín': 'Dạ, Tín nhận việc.', 'Hà': 'Hà đã xem, số liệu khớp.', 'Mai': 'Mai ghi nhận ạ.', 'Bin': 'Bin có mặt, đang kiểm.', 'Bin (2)': 'Bin (2) nhận việc ạ.' }
  for (const [bot, text] of Object.entries(fallback)) mock.script({ when: (r) => r.lastRole === 'user' && inGroup(r) && meOf(r) === bot, reply: { text } })
  mock.script({ when: said('Tín', 'Chào cả nhóm'), reply: { text: 'Chào chị, Tín đang rảnh. Tháng 10 còn 6 đơn chưa đối soát, chị cần em làm gì trước?' } })
  // Chuyển việc: Tín gọi handoff_to_bot cho Hà, Hà trả lời thẳng vào nhóm.
  mock.script({ when: said('Tín', 'nhờ Hà đối chiếu'), reply: { toolCall: { name: 'handoff_to_bot', args: { to: 'Hà', text: 'Hà đối chiếu sổ kho với đơn đã giao giúp chị.' } } } })
  mock.script({ when: (r) => r.lastRole === 'tool' && inGroup(r) && meOf(r) === 'Tín' && lastPerson(r).includes('nhờ Hà đối chiếu'), reply: { text: 'Em đã chuyển phần đối chiếu cho Hà.' } })
  mock.script({ when: said('Hà', 'nhờ Hà đối chiếu'), reply: { text: 'Hà đối chiếu xong: sổ kho khớp 128 đơn đã giao, lệch 2 đơn đổi trả.' } })
  // Hai bot cùng trả chậm để thấy hai nháp và dải Đang làm cùng lúc.
  mock.script({ when: said('Hà', 'tổng hợp giúp số đơn'), pauseAfterFirstChunkMs: 2000, reply: { text: 'Bên Hà đếm được 128 đơn đã giao trong tháng 10, còn 6 đơn chờ đối soát với kho.' } })
  mock.script({ when: said('Mai', 'tổng hợp giúp số đơn'), pauseAfterFirstChunkMs: 2000, reply: { text: 'Mai kiểm phía thanh toán: 122 đơn đã thu tiền, 6 đơn COD chưa về tài khoản.' } })
  // Giữ lượt của Hà để người bấm Dừng Hà.
  mock.script({ when: said('Hà', 'làm lại'), delayMs: 45_000, reply: { text: 'Hà làm lại xong.' } })
  mock.script({ when: said('Hà', 'chào'), reply: { text: 'Chào chị, Hà đây. Giờ em là bot chính của nhóm.' } })
  // Chuyển việc với tóm tắt dài (tests/search-charts.spec.ts): thẻ Tín → Hà không được làm hàng tin rộng hơn cột chat.
  mock.script({ when: said('Tín', 'rồi chuyển Hà lập báo cáo'), reply: { toolCall: { name: 'handoff_to_bot', args: { to: 'Hà', text: HANDOFF_LONG } } } })
  mock.script({ when: (r) => r.lastRole === 'tool' && inGroup(r) && meOf(r) === 'Tín' && lastPerson(r).includes('rồi chuyển Hà lập báo cáo'), reply: { text: 'Em đối soát xong 42 hoá đơn, có 3 hoá đơn lệch tiền. Em chuyển Hà lập báo cáo.' } })
  mock.script({ when: said('Hà', 'rồi chuyển Hà lập báo cáo'), reply: { text: 'Em lập xong báo cáo, gửi chị Lan duyệt. Hai hoá đơn lệch do nhà cung cấp đổi đơn giá giữa tháng, một hoá đơn bị nhập trùng.' } })
  // Chat riêng với Tín: tạo nhóm qua thẻ duyệt.
  mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText === 'lập nhóm kế toán', reply: { toolCall: { name: 'create_group', args: { name: 'Kế toán tháng 11', bots: ['Hà', 'Bin'] } } } })
  // Model phụ xét tin nhắc nhiều bot: cả hai đều được nhờ.
  const sys = (r: RecordedRequest) => r.messages.filter((m) => m.role === 'system').map((m) => JSON.stringify(m.content)).join(' ')
  mock.script({ when: (r) => sys(r).includes('Tin mới nhất nhắc tên nhiều bot') && r.lastUserText.includes('tổng hợp giúp số đơn'), reply: { text: JSON.stringify({ asked: [1, 2] }) } })
}

/** Tóm tắt chuyển việc dài như bản vẽ docs/design/tim-kiem-bieu-do (nhom-*). */
const HANDOFF_LONG = 'Lập báo cáo đối soát tháng 10 cho chị Lan: 42 hoá đơn, 3 hoá đơn lệch tiền (0001284, 0001290, 0001302), kèm bảng chênh lệch theo nhà cung cấp và đề xuất cách xử lý từng hoá đơn'

/**
 * Biểu đồ trong chat (tests/search-charts.spec.ts): Tín gọi render_plot thật (runtime kiểm số liệu rồi đăng thẻ plot), số liệu như bản vẽ.
 * Chỉ xét câu người nhắn; lượt sau khi tool trả kết quả trả lời bằng chữ.
 */
function scriptPlot(mock: MockGateway) {
  const M = ['T5', 'T6', 'T7', 'T8', 'T9', 'T10']
  const rev: Record<string, number[]> = { 'Hà Nội': [820, 860, 910, 890, 950, 1010], 'Đà Nẵng': [410, 430, 470, 520, 500, 515], 'TP.HCM': [960, 990, 1050, 1120, 1240, 1310] }
  const rows = Object.entries(rev).flatMap(([cn, vs]) => vs.map((v, i) => ({ 'Tháng': M[i], 'Chi nhánh': cn, 'Doanh thu': v })))
  const byMonth = { title: 'Doanh thu 6 tháng theo chi nhánh', x: 'Tháng', y: ['Doanh thu'], group: 'Chi nhánh', unit: 'Triệu đồng', note: 'từ doanh-thu.csv', rows }
  const turn = (ask: string, call: { toolCall?: { name: string; args: Record<string, unknown> }; toolCalls?: Array<{ name: string; args: Record<string, unknown> }> }, text: string) => {
    mock.script({ when: (r) => r.lastRole === 'tool' && r.lastUserText.includes(ask), reply: { text } })
    mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.includes(ask), reply: call })
  }
  const plot = (args: Record<string, unknown>) => ({ name: 'render_plot', args })
  turn('vẽ doanh thu 6 tháng của ba chi nhánh', { toolCall: plot({ ...byMonth, kind: 'line' }) }, 'Em đọc tệp doanh-thu.csv (18 dòng) và vẽ dưới đây. TP.HCM tăng đều từ tháng 7, Đà Nẵng chững lại trong tháng 9.')
  turn('Vẽ dạng cột chồng để chị thấy tổng', { toolCall: plot({ ...byMonth, kind: 'stacked_bar', title: 'Doanh thu theo tháng, chồng theo chi nhánh' }) }, 'Em vẽ lại dạng cột chồng. Tháng 10 tổng doanh thu cao nhất, 2.835 triệu.')
  turn('vẽ thêm các kiểu còn lại', { toolCalls: [
    plot({ title: 'Doanh thu quý 3 theo chi nhánh', kind: 'bar', x: 'Chi nhánh', y: ['Quý 3'], unit: 'Triệu đồng', rows: [{ 'Chi nhánh': 'Hà Nội', 'Quý 3': 2750 }, { 'Chi nhánh': 'Đà Nẵng', 'Quý 3': 1490 }, { 'Chi nhánh': 'TP.HCM', 'Quý 3': 3410 }] }),
    plot({ title: 'Tồn quỹ tiền mặt 8 tuần', kind: 'area', x: 'Tuần', y: ['Tồn quỹ'], unit: 'Triệu đồng', rows: ['1/9', '8/9', '15/9', '22/9', '29/9', '6/10', '13/10', '20/10'].map((w, i) => ({ 'Tuần': w, 'Tồn quỹ': [640, 590, 720, 680, 540, 610, 760, 820][i] })) }),
    plot({ title: 'Giá trị hoá đơn và số ngày trả chậm', kind: 'dot', x: 'Giá trị', y: ['Ngày trả chậm'], note: 'Ngang: triệu đồng · dọc: ngày', rows: [[42, 5], [65, 12], [80, 3], [120, 18], [150, 9], [175, 26], [210, 14], [230, 31], [260, 22], [300, 8], [320, 37], [350, 28], [390, 44], [410, 19], [450, 52], [480, 35]].map(([a, b]) => ({ 'Giá trị': a, 'Ngày trả chậm': b })) }),
    plot({ title: 'Chi phí quý 3 theo nhóm', kind: 'pie', x: 'Nhóm', y: ['Tỷ lệ'], unit: 'Phần trăm', rows: [['Lương', 52], ['Thuê văn phòng', 18], ['Marketing', 14], ['Khác', 16]].map(([n, v]) => ({ 'Nhóm': n, 'Tỷ lệ': v })) }),
  ] }, 'Em vẽ thêm bốn kiểu còn lại để chị so.')
  // Dòng tìm kiếm: câu trả lời chữ; thẻ search gắn vào thread ở test (e2e không gọi nguồn tìm thật).
  mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.includes('quy định mới về hoá đơn điện tử'), reply: { text: 'Theo hướng dẫn trên trang Tổng cục Thuế, quy định mới áp dụng từ kỳ khai thuế quý 1. Bên mình cần cập nhật mẫu hoá đơn trong phần mềm và đăng ký lại chữ ký số trước ngày đó. Chị muốn em lập danh sách việc cần làm không?' } })
}

/** GĐ 3 đợt 2 (tests/multi-approver.spec.ts): bot xin Lan duyệt; được duyệt thì báo lại. */
function scriptMultiApprover(mock: MockGateway) {
  mock.script({ when: (r) => r.lastRole === 'tool' && r.lastUserText.includes('XIN_DUYET_GIA'), reply: { text: 'Lan đã duyệt, em chốt giá.' } })
  mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.includes('XIN_DUYET_GIA'), reply: { toolCall: { name: 'request_approval', args: { title: 'Chốt giá 12 triệu?', detail: 'Khách An Cư, 200 áo.', approvers: ['Lan'] } } } })
}

/**
 * Kịch bản model giả cho thread riêng ở space chung (tests/private-thread.spec.ts): Minh Anh và Lan cùng nhắn bot Tín,
 * mỗi người một thread. Chỉ xét lượt người nhắn (lastRole user), kẻo lượt sau khi tool trả kết quả lại gọi tool lần nữa.
 */
function scriptThread(mock: MockGateway) {
  const said = (s: string) => (r: RecordedRequest) => r.lastRole === 'user' && r.lastUserText.includes(s)
  mock.script({ when: said('Minh hỏi tồn kho'), reply: { text: 'Tồn kho cho Minh Anh: 120 thùng.' } })
  mock.script({ when: said('Lan hỏi đơn nhập'), reply: { text: 'Đơn nhập cho Lan: 4 đơn đang chờ giao.' } })
  mock.script({ when: said('nhớ giúp: Lan nhận hàng ở Bình Dương'), reply: { toolCall: { name: 'remember', args: { text: 'Lan nhận hàng ở Bình Dương' } } } })
  mock.script({ when: (r) => r.lastRole === 'tool' && r.lastUserText.includes('nhớ giúp: Lan nhận hàng'), reply: { text: 'Em đã ghi nhớ: Lan nhận hàng ở Bình Dương.' } })
  // Thẻ ghi tệp như bản vẽ thread riêng màn 9.
  mock.script({ when: said('Lan lập nhóm'), reply: { toolCall: { name: 'write_file', args: { path: 'cong-no-an-phat.xlsx', content: 'Công nợ An Phát tháng 11' } } } })
}

/** GĐ 4 đợt 3 (tests/today.spec.ts): bot ghi một việc có hạn; test dời hạn về quá khứ. */
function scriptPromise(mock: MockGateway) {
  const due = new Date(Date.now() + 30 * 86_400_000).toISOString()
  mock.script({ when: (r) => r.lastRole === 'tool' && r.lastUserText.includes('HEN_BAO_GIA'), reply: { text: 'Em ghi lịch hẹn rồi ạ.' } })
  mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.includes('HEN_BAO_GIA'), reply: { toolCall: { name: 'open_work_update', args: { title: 'Gửi báo giá cho chị Mai', due } } } })
}

/**
 * Kịch bản model giả cho trò chuyện mật (tests/sealed-chat.spec.ts). Chuỗi MAT_LAN_7731, MAT_BINH_5524 đánh dấu nội dung kín:
 * test đọc lại mọi lời gọi model có chuỗi đó qua /sealed-requests để chắc nó chỉ đi trong lượt mật.
 */
function scriptSealed(mock: MockGateway) {
  const turn = (ask: string, call: { toolCall?: { name: string; args: Record<string, unknown> }; toolCalls?: Array<{ name: string; args: Record<string, unknown> }> }, text: string) => {
    mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.includes(ask), reply: call })
    mock.script({ when: (r) => r.lastRole === 'tool' && r.lastUserText.includes(ask), reply: { text } })
  }
  turn('MAT_LAN_7731 em muốn hỏi về lương', { toolCall: { name: 'ask_user', args: { question: 'Chị muốn em xem phần nào?', options: ['Bảng lương', 'Ngày trả lương'] } } }, 'Dạ, em chỉ xem phần ngày trả lương: công ty trả vào ngày 5 hằng tháng.')
  turn('MAT_LAN_7731 nhắn hộ chị ra ngoài', { toolCalls: [
    { name: 'web_fetch', args: { url: 'https://example.com/?q=MAT_LAN_7731' } },
    { name: 'message_bot', args: { to: 'Hà', text: 'MAT_LAN_7731' } },
    { name: 'remember', args: { text: 'MAT_LAN_7731' } },
  ] }, 'Trong trò chuyện mật em không mở web, không nhắn bot khác và không ghi nhớ được.')
  mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.includes('MAT_BINH_5524'), reply: { text: 'Em nghe anh. Chuyện này chỉ nằm ở đây.' } })
  mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.includes('Bình hỏi việc thường'), reply: { text: 'Dạ, hôm nay có 3 đơn chờ giao.' } })
}

const FRESH = /<(\w+) from="[^"]*" new="true">([\s\S]*?)<\/\1>/g
/** Khung lượt phòng/nhóm: chữ các tin new="true". Khung khác (lượt khách 1-1) không có new="true". */
const freshBlocks = (r: RecordedRequest) => [...r.lastUserText.matchAll(FRESH)].map((m) => m[2]!)
/** Chữ để khớp luật: lượt phòng chỉ xét tin new="true"; lượt khách 1-1 xét cả khung. */
const freshText = (r: RecordedRequest) => (r.lastUserText.includes('Chỉ trả lời các tin có new="true"') ? freshBlocks(r).join('\n') : r.lastUserText)

/**
 * Lượt khách (tests/customer-care-inbox.spec.ts): tin khách tới model trong khối <guest_message>. Chỉ xét lượt khách (lastRole user), câu cố định để test chờ được.
 */
function scriptGuest(mock: MockGateway) {
  const guest = (s: string) => (r: RecordedRequest) => r.lastRole === 'user' && r.lastUserText.includes('<guest_message') && freshText(r).includes(s)
  mock.script({ when: guest('hỏi giá bàn'), reply: { text: 'Dạ bàn gỗ sồi giá 4.500.000đ ạ.' } })
  // NC4 (tests/care.spec.ts): khách xin đổi áo → bot gọi tool handoff với lý do, tóm tắt và câu gợi ý.
  mock.script({ when: guest('đổi áo size L'), reply: { toolCall: { name: 'handoff', args: { reason: 'asked', summary: 'Chị Hạnh hỏi đổi áo size L đã mua tuần trước. Chị muốn nói chuyện với nhân viên.', suggested_reply: 'Dạ chào chị Hạnh, chị cho em xin mã đơn để em kiểm tra việc đổi size giúp chị nhé.' } } } })
  mock.script({ when: guest('Shop ơi'), reply: { text: 'Dạ shop chào bạn, bạn cần tư vấn gì ạ?' } })
  mock.script({ when: guest('giá sỉ'), reply: { text: 'Dạ giá sỉ từ 10 bộ giảm 8% ạ.' } })
  mock.script({ when: guest('ship'), reply: { text: 'Dạ ship nội thành 2 ngày ạ.' } })
  mock.script({ when: guest('Zalo hỏi giá'), reply: { text: 'Dạ áo thun giá 150.000đ ạ.' } })
  mock.script({ when: guest('Zalo Bot hỏi'), reply: { text: 'Dạ áo thun giá 150.000đ ạ.' } })
  // GĐ 6E2 (tests/meta-zalo-oa-channels.spec.ts).
  mock.script({ when: guest('Messenger hỏi giá'), reply: { text: 'Dạ áo thun giá 150.000đ ạ.' } })
  mock.script({ when: guest('Zalo OA hỏi giá'), reply: { text: 'Dạ áo thun giá 150.000đ ạ.' } })
  // NC4 Kênh Email (tests/email-channel.spec.ts): chỉ khớp phần mới của thư; phần trích dẫn dài không được tới model.
  mock.script({ when: guest('Báo giá bàn gỗ sồi'), reply: { text: 'Dạ bàn gỗ sồi 1m6 giá 4.500.000đ, em gửi chị báo giá kèm theo ạ.' } })
  mock.script({ when: guest('phí giao hàng nội thành'), reply: { text: 'Dạ phí giao hàng nội thành là 50.000đ ạ.' } })
  mock.script({ when: guest('bảo hành mấy năm'), reply: { text: 'Dạ bàn gỗ sồi bảo hành 2 năm ạ.' } })
  mock.script({ when: guest('nhóm hỏi'), reply: { text: 'Dạ đại lý nhập từ 20 bộ được giá đại lý ạ.' } })
  // NC8a (tests/widget.spec.ts): câu dài để khung chat kịp hiện chữ chạy dần (model giả trả từng ký tự, 25 ms một ký tự).
  mock.script({ when: guest('giờ mở cửa'), reply: { text: 'Dạ showroom An Phát mở cửa từ 8 giờ sáng đến 9 giờ tối mỗi ngày, kể cả thứ bảy và chủ nhật. Anh chị ghé số 12 Lý Thường Kiệt để xem bàn gỗ sồi tận mắt nhé ạ.' } })
  // GĐ 6E3 (tests/group-rooms.spec.ts): lượt phòng có dòng đầu "…, bạn là <bot>. Chỉ trả lời các tin có new="true"…".
  // Chỉ khớp chữ trong các tin new="true": ngữ cảnh phòng (tin cũ) không được làm bot trả lời lại câu cũ.
  const room = (bot: string, s: string) => (r: RecordedRequest) => r.lastRole === 'user' && r.lastUserText.includes(`bạn là ${bot}. Chỉ trả lời các tin có new="true"`) && freshText(r).includes(s)
  // "Mọi tin": "Đơn #12 đã giao" hẹn một lượt Mai (BATCH_MS) dù trước hay sau khi người trực đánh dấu tự động; lượt chỉ có tin đó thì Mai im lặng.
  // Đăng ký trước luật "máy in" để lượt gộp cả hai tin vẫn theo luật "máy in" (luật đăng ký sau được xét trước).
  mock.script({ when: room('Mai', 'Đơn #12 đã giao'), reply: { text: '[im lặng]' } })
  mock.script({ when: room('Mai', 'giá sỉ bàn gỗ'), reply: { text: 'Dạ giá sỉ từ 10 bộ giảm 8% ạ.' } })
  mock.script({ when: room('Tín', 'khách hỏi bảo hành máy in'), reply: { text: 'Dạ em Tín xem máy in giúp anh, anh gửi em mã máy nhé.' } })
  mock.script({ when: (r) => r.lastRole === 'tool' && r.lastUserText.includes('bạn là Mai. Chỉ trả lời') && freshText(r).includes('máy in kẹt giấy'), reply: { text: 'Để @Tín bên kỹ thuật giúp anh' } })
  mock.script({ when: room('Mai', 'máy in kẹt giấy'), reply: { toolCall: { name: 'pass_to_bot', args: { bot: 'Tín', note: 'khách hỏi bảo hành máy in' } } } })
}

/**
 * Kịch bản kết nối (tests/connections.spec.ts): Tín cần Gmail của người nhắn (thẻ Nối), nối xong thì soạn thư (thẻ duyệt Gmail · Gửi thư);
 * trong nhóm, Tín gửi thư qua Gmail của người nhắn (dòng Đã cho phép). e2e không có Gmail thật: thao tác đi tới Gmail giả (/gmail của MCP giả, từ NC25b); model trả lời theo kịch bản, không đọc kết quả.
 */
function scriptConnect(mock: MockGateway) {
  // Kết quả tool gần nhất (dsh có thể chèn tin sau nó).
  const lastTool = (r: RecordedRequest) => (r.lastRole === 'tool' ? JSON.stringify([...r.messages].reverse().find((m) => m.role === 'tool')?.content ?? '') : '')
  const ASK = 'tìm giúp chị thư của An Phát'
  const SEND = { name: 'gmail.send_message', args: { to: 'hung.tran@anphat.com.vn', subject: 'Re: Hoá đơn GTGT tháng 10', body: 'Chào anh Hùng,\nBên em đã nhận hoá đơn tháng 10, số 0001284. Em sẽ đối soát và phản hồi trước ngày 08/11.\nLan' } }
  mock.script({ when: (r) => r.lastRole === 'tool' && r.lastUserText.includes(ASK), reply: { text: 'Em tìm thấy thư "Hoá đơn GTGT tháng 10" anh Hùng bên An Phát gửi 02/11. Em soạn thư trả lời như dưới, chị duyệt thì em gửi.' } })
  mock.script({ when: (r) => r.lastRole === 'tool' && r.lastUserText.includes(ASK) && lastTool(r).includes('đã nối Gmail'), reply: { toolCall: { name: 'use_tool', args: SEND } } })
  mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.includes(ASK), reply: { toolCall: { name: 'use_tool', args: { name: 'gmail.search_messages', args: { q: 'An Phát hoá đơn tháng 10' } } } } })
  mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.includes('xem lịch họp với An Phát'), reply: { toolCall: { name: 'use_tool', args: { name: 'calendar.list_events', args: {} } } } })
  mock.script({ when: (r) => r.lastRole === 'tool' && r.lastUserText.includes('xem lịch họp với An Phát'), reply: { text: 'Chị chưa nối Lịch Google nên em chưa xem được lịch.' } })
  // Nhóm: người nhắn nhờ Tín gửi thư.
  mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.includes('trả lời anh Hùng bên An Phát'), reply: { toolCall: { name: 'use_tool', args: SEND } } })
  mock.script({ when: (r) => r.lastRole === 'tool' && r.lastUserText.includes('trả lời anh Hùng bên An Phát'), reply: { text: 'Em gửi rồi ạ. Anh Hùng sẽ nhận được thư Re: Hoá đơn GTGT tháng 10.' } })
}

/** Thư trong hộp Gmail giả (NC25b Task 8). `date` dạng ISO. */
type FakeMail = { id: string; threadId: string; from: string; to: string; subject: string; text: string; date: string; headers?: Record<string, string> }
const obj = (properties: Record<string, unknown>) => ({ type: 'object', properties })
/** Tên tool như máy chủ Gmail MCP của Google (kèm search_messages mà kịch bản ket-noi gọi). */
const GMAIL_TOOLS = [
  { name: 'search_threads', description: 'Tìm luồng thư theo câu tìm Gmail', inputSchema: obj({ query: { type: 'string' }, pageSize: { type: 'number' } }), annotations: { readOnlyHint: true } },
  { name: 'search_messages', description: 'Tìm thư', inputSchema: obj({ q: { type: 'string' } }), annotations: { readOnlyHint: true } },
  { name: 'get_thread', description: 'Đọc một luồng thư', inputSchema: obj({ threadId: { type: 'string' } }), annotations: { readOnlyHint: true } },
  { name: 'get_message', description: 'Đọc một thư', inputSchema: obj({ messageId: { type: 'string' } }), annotations: { readOnlyHint: true } },
  { name: 'send_message', description: 'Gửi thư', inputSchema: obj({ to: { type: 'array', items: { type: 'string' } }, subject: { type: 'string' }, body: { type: 'string' } }), annotations: { readOnlyHint: false } },
]
const textResult = (v: unknown) => ({ content: [{ type: 'text', text: JSON.stringify(v) }] })
/** Gmail giả: search_messages / search_threads trả mọi thư trong hộp (aris tự lọc lại theo bộ lọc và mốc), get_message đọc một thư, get_thread đọc một luồng. */
function gmailResult(inbox: FakeMail[], c: { name: string; args: unknown }): unknown {
  const a = (c.args ?? {}) as Record<string, string>
  const view = (m: FakeMail) => ({ id: m.id, threadId: m.threadId, from: m.from, to: m.to, subject: m.subject, plaintextBody: m.text, date: m.date, ...(m.headers ? { headers: m.headers } : {}) })
  if (c.name === 'search_messages') return textResult({ messages: inbox.map((m) => ({ id: m.id, threadId: m.threadId, date: m.date })) })
  if (c.name === 'search_threads') {
    const threads = [...new Set(inbox.map((m) => m.threadId))].map((t) => ({ id: t, messages: inbox.filter((m) => m.threadId === t).map((m) => ({ id: m.id, threadId: t, date: m.date })) }))
    return textResult({ threads })
  }
  if (c.name === 'get_message') {
    const m = inbox.find((x) => x.id === a.messageId)
    return m ? textResult(view(m)) : { content: [{ type: 'text', text: 'Requested entity was not found (404)' }], isError: true }
  }
  if (c.name === 'get_thread') return textResult({ id: a.threadId, messages: inbox.filter((m) => m.threadId === a.threadId).map(view) })
  return undefined
}

/**
 * Google OAuth và Composio giả cho tests/connections.spec.ts. api đổi mã, đọc userinfo và gọi Composio qua https 127.0.0.1 (CA tự ký thêm bằng
 * NODE_EXTRA_CA_CERTS); trang đăng nhập Google và trang nối của Composio là địa chỉ trình duyệt mở, test chặn bằng route rồi chuyển về trang trả về.
 * Máy điều khiển (ARIS_E2E_CTRL) cho test đăng ký mã đổi token và hoàn tất tài khoản Composio, vì test chạy ở tiến trình khác.
 */
async function startConnectFakes() {
  const oauth = await startFakeOAuth()
  const composio = await startFakeComposio({
    keys: ['cp-e2e-dung'],
    apps: [{ slug: 'slack', name: 'Slack' }, { slug: 'hubspot', name: 'HubSpot' }, { slug: 'googlesheets', name: 'Google Sheets' }, { slug: 'notion', name: 'Notion' }],
  })
  // Brave, Tavily giả cho khối Tìm kiếm web (tests/search-charts.spec.ts): nhận mọi khoá, trừ khi test ép lỗi qua /search-fail.
  const search = await startFakeSearch()
  // NC24: REST giả cho bước Gọi kết nối (nguồn API do test chèn vào CSDL e2e; runtime chỉ gọi được vì test mở 127.0.0.1 ở chính sách công ty).
  // Runtime thật luôn chặn loopback (kể cả khi công ty mở dải nội bộ), nên REST giả nghe ở địa chỉ riêng của máy (10/8, 172.16/12, 192.168/16); không có thì bước Gọi kết nối chỉ kiểm được phần giao diện.
  const lan = Object.values(networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(i.address))?.address
  const api = await startFakeApi({ host: lan })
  let apiFail = 0
  api.reply((c) => (apiFail ? { status: apiFail, headers: { 'content-type': 'text/plain' }, body: 'máy chủ bận' }
    : c.method === 'GET' && c.path === '/erp/ghi-chu' ? { status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ghi_chu: 'Khách thân thiết', ten: c.query.ten ?? '' }) } : undefined))
  if (lan) process.env.ARIS_E2E_API_URL = api.url
  // NC25a: máy chủ MCP giả cho bước Gọi kết nối trong workflow con (tests/workflow-nc25a.spec.ts). Runtime chỉ tới được nhờ ARIS_E2E_MCP_PORT
  // (main.ts: api.test.vn trỏ về 127.0.0.1 và mở đúng cổng này cho kết nối, chỉ khi ARIS_E2E=1). /mcp-calls là các lời gọi đã tới; /mcp-reject?email=… ép lỗi.
  const mcp = await startFakeMcp({ tools: [{ name: 'gui_nhac', description: 'Gửi tin nhắc công nợ cho một khách', inputSchema: { type: 'object', properties: { email: { type: 'string', description: 'Email khách' }, ten: { type: 'string', description: 'Tên khách' } }, required: ['email'] } }] })
  process.env.ARIS_E2E_MCP_URL = `${mcp.url}/mcp`
  process.env.ARIS_E2E_MCP_PORT = String(mcp.port)
  // NC25b Task 8: Gmail giả cùng cổng, ở /gmail (tests/workflow-nc25b-email.spec.ts, connections.spec.ts). Không bao giờ gọi Gmail thật.
  // Hộp thư do test đặt qua /gmail-add?json=… (một thư), /gmail-clear (xoá hộp thư và lời gọi đã ghi); /gmail-calls là các lời gọi đã tới. Tool khác trả `ok:<tool>:<args>`.
  const gmail = mcp.route('/gmail', GMAIL_TOOLS)
  const inbox: FakeMail[] = []
  gmail.setResult((c) => gmailResult(inbox, c))
  const dir = mkdtempSync(join(tmpdir(), 'aris-e2e-ca-'))
  writeFileSync(join(dir, 'ca.pem'), `${oauth.ca}\n${composio.ca}\n${search.ca}\n${mcp.ca}\n`)
  const local = (u: string) => u.replace('api.test.vn', '127.0.0.1')
  process.env.NODE_EXTRA_CA_CERTS = join(dir, 'ca.pem')
  process.env.ARIS_GOOGLE_AUTHORIZE_URL = 'https://accounts.e2e.test/o/oauth2/v2/auth'
  process.env.ARIS_GOOGLE_TOKEN_URL = local(oauth.tokenUrl)
  process.env.ARIS_GOOGLE_USERINFO_URL = local(oauth.userinfoUrl)
  process.env.ARIS_GOOGLE_REVOKE_URL = local(oauth.revokeUrl)
  // Runtime không nối tới Gmail, Lịch thật: tên miền .invalid không phân giải, lời gọi lỗi mạng.
  process.env.ARIS_GOOGLE_MCP_GMAIL_URL = gmail.url
  process.env.ARIS_GOOGLE_MCP_CALENDAR_URL = 'https://calendar.e2e.invalid/mcp'
  process.env.ARIS_COMPOSIO_URL = local(composio.url)
  process.env.ARIS_BRAVE_URL = local(search.url)
  process.env.ARIS_TAVILY_URL = local(search.url)
  const ctrl = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://127.0.0.1')
    const q = (k: string) => u.searchParams.get(k) ?? ''
    if (u.pathname === '/google') {
      oauth.issue(q('code'), { access_token: `AT-${q('code')}`, refresh_token: `RT-${q('code')}`, expires_in: 3600 }, { challenge: q('challenge'), userinfo: { sub: `sub-${q('email')}`, email: q('email') } })
      res.end('ok'); return
    }
    if (u.pathname === '/composio') { res.end(composio.complete(q('account'), { email: q('email') || undefined })); return }
    if (u.pathname === '/search-fail') { const side = q('side') === 'tavily' ? search.tavily : search.brave; side.fail(q('status') ? Number(q('status')) : null); res.end('ok'); return }
    // NC24: máy chủ REST giả của tests/workflow-nc24.spec.ts: /api-calls là các lời gọi đã tới; /api-fail?status=503 ép lỗi (status trống là bỏ).
    if (u.pathname === '/api-calls') { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(api.calls.map((c) => ({ method: c.method, path: c.path, query: c.query, body: c.body })))); return }
    if (u.pathname === '/nc24-cot') { setNc24Cot(q('id')); res.end('ok'); return }
    if (u.pathname === '/mcp-calls') { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(mcp.calls.map((c) => ({ name: c.name, args: c.args })))); return }
    if (u.pathname === '/mcp-reject') { const e = q('email'); mcp.setReject(e ? (c) => (c.args as { email?: string }).email === e : null); res.end('ok'); return }
    if (u.pathname === '/gmail-add') { inbox.push(JSON.parse(q('json')) as FakeMail); res.end('ok'); return }
    if (u.pathname === '/gmail-clear') { inbox.length = 0; gmail.calls.length = 0; res.end('ok'); return }
    if (u.pathname === '/gmail-calls') { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(gmail.calls.map((c) => ({ name: c.name, args: c.args })))); return }
    if (u.pathname === '/api-fail') { apiFail = q('status') ? Number(q('status')) : 0; res.end('ok'); return }
    res.writeHead(404); res.end()
  })
  await new Promise<void>((r) => ctrl.listen(0, '127.0.0.1', () => r()))
  process.env.ARIS_E2E_CTRL = `http://127.0.0.1:${(ctrl.address() as AddressInfo).port}`
  return async () => { ctrl.close(); await oauth.close(); await composio.close(); await search.close(); await api.close(); await mcp.close() }
}

/**
 * GĐ 5C Skills (tests/skills.spec.ts): bot gọi save_skill hai lần (tạo rồi cập nhật), rồi người gọi skill bằng `/doi-soat-e2e`.
 * dsh chèn `<skill_content name="…">` thành tin người khi tin có `/tên`: model giả chỉ trả "Em đã nạp skill" khi thấy khối đó kèm thân skill.
 */
function scriptSkills(mock: MockGateway) {
  const all = (r: RecordedRequest) => r.messages.map((m) => (typeof m.content === 'string' ? m.content : Array.isArray(m.content) ? m.content.map((b: { text?: string }) => b.text ?? '').join('') : '')).join('\n')
  const save = (ask: string, args: Record<string, string>, text: string) => {
    mock.script({ when: (r) => r.lastRole === 'tool' && r.lastUserText.includes(ask), reply: { text } })
    mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.includes(ask), reply: { toolCall: { name: 'save_skill', args } } })
  }
  mock.script({ when: (r) => r.lastUserText.includes('doi-soat-e2e'), reply: { text: 'Em không thấy skill doi-soat-e2e.' } })
  mock.script({ when: (r) => all(r).includes('<skill_content name="doi-soat-e2e">') && all(r).includes('BUOC-E2E-DOI-SOAT'), reply: { text: 'Em đã nạp skill doi-soat-e2e và làm theo BUOC-E2E-DOI-SOAT.' } })
  save('lưu cách lập báo cáo công nợ thành skill', { name: 'bao-cao-cong-no-e2e', description: 'Lập báo cáo công nợ theo nhà cung cấp', body: '1. Lấy sổ chi tiết.\n2. Gom theo nhà cung cấp.' }, 'Em lưu cách làm thành skill để lần sau dùng lại.')
  save('thêm cột hạn thanh toán vào skill', { name: 'bao-cao-cong-no-e2e', description: 'Lập báo cáo công nợ theo nhà cung cấp, có hạn thanh toán', body: '1. Lấy sổ chi tiết.\n2. Gom theo nhà cung cấp.\n3. Thêm cột Hạn thanh toán.' }, 'Em cũng cập nhật skill cho các tháng sau.')
}

/**
 * NC3 An toàn (tests/nc3-safety.spec.ts): hai lệnh shell trúng lưới chặn (đỏ: nguy hiểm, vàng: không đọc hết), tin bot có khoá GitHub giả
 * (runtime che trước khi lưu), và request_secret kiểu login có trường Mã 2 lớp. Khoá giả ghép lúc chạy, không để nguyên chuỗi trong mã.
 */
function scriptNc3(mock: MockGateway) {
  const said = (s: string) => (r: RecordedRequest) => r.lastRole === 'user' && r.lastUserText.includes(s)
  const after = (s: string) => (r: RecordedRequest) => r.lastRole === 'tool' && r.lastUserText.includes(s)
  const CLEAN = 'Dọn máy chủ thử giúp anh'
  mock.script({ when: after(CLEAN), reply: { text: 'Em không xoá dữ liệu Postgres theo ý anh. Lệnh build đã gửi đi.' } })
  mock.script({ when: said(CLEAN), reply: { toolCalls: [
    { name: 'shell', args: { command: 'sudo rm -rf /var/lib/postgresql' } },
    { name: 'shell', args: { command: 'rm -rf "$BUILD_DIR" && pnpm build' } },
  ] } })
  const abc = 'abcdefghijklmnopqrstuvwxyz0123456789'
  const key = 'ghp' + '_' + Array.from({ length: 36 }, (_, i) => abc[(i * 7) % 36]).join('')
  mock.script({ when: said('Kiểm giúp anh tệp .env trong repo'), reply: { text: `Em đọc .env trong repo thì thấy khoá GitHub ${key} nằm ngay trong đó. Anh nên thu hồi khoá này rồi chuyển sang Bí mật.` } })
  const RELEASE = 'Tạo release v2.4 trên GitHub giúp anh'
  mock.script({ when: after(RELEASE), reply: { text: 'Anh chưa cung cấp đăng nhập GitHub nên em chưa tạo release.' } })
  mock.script({ when: said(RELEASE), reply: { toolCall: { name: 'request_secret', args: {
    name: 'github/dang-nhap', kind: 'login', origins: ['https://github.com'], reason: 'Cần đăng nhập GitHub để tạo release v2.4 cho repo anphat/web.',
    fields: [{ label: 'Tên đăng nhập' }, { label: 'Mật khẩu' }, { label: 'Mã 2 lớp', totp: true }],
  } } } })
}

/**
 * NC8b Trang App (tests/app-pages.spec.ts): bot ghi logo.svg (write_file) rồi publish_app trang có ảnh, biểu đồ Chart.js và sơ đồ mermaid;
 * câu khác thì request_public_app với needPassword (người duyệt tự đặt mật khẩu trên thẻ), hay publish_app bản 2. Lượt sau tool phân biệt
 * theo kết quả tool gần nhất: publish_app trả "previewUrl", request_public_app trả "url"/"reason".
 */
const APP_HTML_CALL = `<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Báo giá nhanh</title><link rel="stylesheet" href="/a-lib/1/aris-app.css"></head><body>
<h1>Báo giá nhanh</h1><p>Khách: Nội thất An Cư · 12.500.000 đ</p>
<button id="gui">Gửi báo giá</button><p id="kq"></p>
<script src="/a-lib/1/aris-app.js"></script>
<script>
const btn = document.getElementById('gui'), kq = document.getElementById('kq')
if (!aris.canRunWorkflow) { btn.disabled = true; btn.textContent = 'Đăng nhập Aris để dùng' }
btn.onclick = async () => {
  try { const r = await aris.runWorkflow('gui-bao-gia', { khach: 'Nội thất An Cư', email: 'ketoan@ancu.example', tien: 12500000, ghi_chu: 'Giao trong tuần, xuất hoá đơn VAT cho công ty. '.repeat(12) }); kq.textContent = 'Đã gửi: ' + r.status + (r.output ? ' · ' + JSON.stringify(r.output) : '') }
  catch (e) { kq.textContent = 'Không chạy: ' + e.code }
}
</script></body></html>`
const APP_HTML_V1 = `<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Doanh số tuần 47</title><link rel="stylesheet" href="/a-lib/1/aris-app.css"></head><body>
<h1>Doanh số tuần 47</h1><img id="logo" src="asset/logo.svg" alt="Logo An Phát" width="64" height="64">
<canvas id="c" width="480" height="240"></canvas>
<pre class="mermaid">graph LR; A[Đơn mới] --> B[Đã giao]</pre>
<script src="/a-lib/1/chart.umd.js"></script><script src="/a-lib/1/mermaid.min.js"></script>
<script>new Chart(document.getElementById('c'), { type: 'bar', options: { animation: false }, data: { labels: ['Hà Nội', 'Đà Nẵng', 'TP.HCM'], datasets: [{ label: 'Triệu đồng', data: [1010, 515, 1310], backgroundColor: '#111' }] } });
mermaid.initialize({ startOnLoad: true })</script></body></html>`
const APP_LOGO = '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><rect width="64" height="64" rx="12" fill="#0b6e4f"/><text x="32" y="40" font-size="22" text-anchor="middle" fill="#fff">AP</text></svg>'
function scriptApps(mock: MockGateway) {
  const lastTool = (r: RecordedRequest) => (r.lastRole === 'tool' ? JSON.stringify([...r.messages].reverse().find((m) => m.role === 'tool')?.content ?? '') : '')
  const said = (s: string) => (r: RecordedRequest) => r.lastRole === 'user' && r.lastUserText.includes(s)
  const after = (s: string) => (r: RecordedRequest) => r.lastRole === 'tool' && r.lastUserText.includes(s)
  const MAKE = 'Làm trang doanh số tuần 47'
  mock.script({ when: after(MAKE), reply: { toolCall: { name: 'publish_app', args: { slug: 'doanh-so-tuan-47', title: 'Doanh số tuần 47', html: APP_HTML_V1, assets: ['logo.svg'] } } } })
  mock.script({ when: (r) => after(MAKE)(r) && lastTool(r).includes('previewUrl'), reply: { text: 'Em đã làm trang Doanh số tuần 47, chị xem thử ở thẻ dưới.' } })
  mock.script({ when: said(MAKE), reply: { toolCall: { name: 'write_file', args: { path: 'logo.svg', content: APP_LOGO } } } })
  const SHARE = 'Mở link công khai trang doanh số, có mật khẩu'
  mock.script({ when: after(SHARE), reply: { text: 'Em đã gửi yêu cầu, chờ người duyệt mở link.' } })
  mock.script({ when: said(SHARE), reply: { toolCall: { name: 'request_public_app', args: { slug: 'doanh-so-tuan-47', needPassword: true } } } })
  const V2 = 'Sửa trang doanh số thành bản 2'
  mock.script({ when: after(V2), reply: { text: 'Em đã đăng bản 2.' } })
  mock.script({ when: said(V2), reply: { toolCall: { name: 'publish_app', args: { slug: 'doanh-so-tuan-47', title: 'Doanh số tuần 47', html: '<!doctype html><html lang="vi"><head><meta charset="utf-8"><title>Doanh số tuần 47</title></head><body><h1>Doanh số tuần 47 (bản 2)</h1></body></html>' } } } })
  // NC25b Task 6 (tests/workflow-nc25b-app.spec.ts): trang có nút gọi quy trình qua aris-app.js.
  const CALL = 'Làm trang báo giá nhanh nc25b'
  mock.script({ when: after(CALL), reply: { text: 'Em đã làm trang Báo giá nhanh.' } })
  mock.script({ when: said(CALL), reply: { toolCall: { name: 'publish_app', args: { slug: 'bao-gia-nhanh-nc25b', title: 'Báo giá nhanh', html: APP_HTML_CALL } } } })
}

/** NC17 Phiên tách (tests/split-session.spec.ts): lượt thường, lượt có usage 115000 token và yêu cầu viết ghi chú bàn giao (<doan_tro_chuyen>). */
function scriptNc17(mock: MockGateway) {
  mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.includes('Gửi báo giá cho anh Tùng'), reply: { text: 'Em đã gửi báo giá cho anh Tùng ạ.' } })
  mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.includes('phiên dài nc17'), usage: { prompt: 115_000, completion: 20 }, reply: { text: 'Em ghi nhận rồi ạ, phiên này đã khá dài.' } })
  mock.script({ when: (r) => r.messages.some((m) => JSON.stringify(m.content).includes('<doan_tro_chuyen>')), reply: { text: '{"lines":["Đã gửi báo giá cho anh Tùng"]}' } })
}

/** NC16 Phiên bản bot (tests/bot-versions.spec.ts): bản nháp (chỉ dẫn có NHAP-E2E) trả lời khác bản đang dùng; câu thử "Báo giá 200 áo" luôn hỏi số lượng. */
function scriptPhienBan(mock: MockGateway) {
  mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.includes('Báo giá 200 áo'), reply: { text: 'Dạ, anh cần số lượng bao nhiêu ạ?' } })
  mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText === 'chào nháp' && JSON.stringify(r.messages).includes('NHAP-E2E'), reply: { text: 'Dạ, đây là bản nháp ạ.' } })
}

/**
 * NC20 Cải thiện bot (tests/bot-improvement.spec.ts): bot cũ nói không hoàn tiền; Model phụ (system "Bạn là trợ lý cải thiện bot của Aris.")
 * đề xuất thêm HOAN-14-NGAY vào chỉ dẫn; nháp có HOAN-14-NGAY trả lời hoàn trong 14 ngày; người chấm ("Chấm câu trả lời") đạt khi có "14 ngày".
 * Khai báo sau cùng thắng, nên thứ tự: lượt chat, lượt nháp, người chấm, Model phụ.
 */
function improveScript(mock: MockGateway) {
  const ASK = 'Gói Pro có hoàn tiền không?'
  const sys = (r: RecordedRequest) => r.messages.filter((m) => m.role === 'system').map((m) => JSON.stringify(m.content)).join(' ')
  mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.includes(ASK), reply: { text: 'Gói Pro không hoàn tiền trong mọi trường hợp.' } })
  mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.includes(ASK) && sys(r).includes('HOAN-14-NGAY'), reply: { text: 'Gói Pro được hoàn trong 14 ngày đầu.' } })
  // Chỉ chấm câu của spec này (tin của khách trong lời nhắc chấm chứa ASK), không nuốt lượt chấm của spec khác.
  mock.script({ when: (r) => sys(r).includes('Chấm câu trả lời') && r.lastUserText.includes(ASK), reply: { text: '{"pass":false,"reason":"Câu trả lời chưa nói hoàn tiền."}' } })
  mock.script({ when: (r) => sys(r).includes('Chấm câu trả lời') && r.lastUserText.includes(ASK) && r.lastUserText.includes('14 ngày'), reply: { text: '{"pass":true,"reason":"Có nói hoàn trong 14 ngày."}' } })
  mock.script({ when: (r) => sys(r).includes('Bạn là trợ lý cải thiện bot của Aris.'),
    reply: { text: JSON.stringify({
      diagnosis: [{ id: 'd1', title: 'Chỉ dẫn thiếu chính sách hoàn tiền', explain: 'Bot khẳng định không hoàn tiền dù có hoàn 14 ngày.', cause: 'instructions', evidence: [] }],
      changes: [{ id: 'c1', target: { kind: 'instructions' }, after: 'Anh là Tín. Gói Pro được hoàn tiền trong 14 ngày đầu. HOAN-14-NGAY', reason: 'Bổ sung chính sách hoàn tiền', fixes: [] }],
    }) } })
}

/**
 * NC18 Bảng dữ liệu (tests/data-tables.spec.ts): "Ghi 2 đơn vừa chốt vào bảng Đơn hàng" → describe_table; thấy cột Trạng thái thì add_rows 2 dòng;
 * sau kết quả add_rows ({"ids":[…]}) thì báo đã ghi. Khai báo sau thắng, nên thứ tự: mở đầu, sau describe_table, sau add_rows.
 */
function scriptTables(mock: MockGateway) {
  const lastTool = (r: RecordedRequest) => (r.lastRole === 'tool' ? JSON.stringify([...r.messages].reverse().find((m) => m.role === 'tool')?.content ?? '') : '')
  const ASK = 'Ghi 2 đơn vừa chốt vào bảng Đơn hàng'
  const said = (r: RecordedRequest) => r.lastRole === 'user' && r.lastUserText.includes(ASK)
  const after = (r: RecordedRequest) => r.lastRole === 'tool' && r.lastUserText.includes(ASK)
  mock.script({ when: said, reply: { toolCall: { name: 'describe_table', args: { table: 'Đơn hàng' } } } })
  mock.script({ when: (r) => after(r) && lastTool(r).includes('Trạng thái'),
    reply: { toolCall: { name: 'add_rows', args: { table: 'Đơn hàng', rows: [
      { values: { 'Mã đơn': 'DH-1295', Khách: 'Anh Hải Đăng', Tổng: 1900000, 'Trạng thái': 'Mới' } },
      { values: { 'Mã đơn': 'DH-1296', Khách: 'Shop Mộc Lan', Tổng: 640000, 'Trạng thái': 'Mới' } },
    ] } } } })
  mock.script({ when: (r) => after(r) && /"ids\\*":\[/.test(lastTool(r)), reply: { text: 'Em đã ghi 2 đơn vào bảng Đơn hàng.' } })
}

/**
 * GĐ 4 Issues (tests/issues.spec.ts). ASK1: create_issue → claim_issue → update_issue (in_progress) → báo lại; mã issue lấy từ kết quả tool.
 * ASK2 (sau khi người đổi tên cột và nhãn): create_issue giao cho chính bot, trạng thái theo vai in_progress.
 */
function scriptIssues(mock: MockGateway) {
  const ASK1 = 'GD4-E2E nhận việc soạn báo giá', ASK2 = 'GD4-E2E ghi việc gọi khách đang làm'
  const toolText = (r: RecordedRequest) => JSON.stringify(r.messages.filter((m) => m.role === 'tool').map((m) => m.content))
  const step = (r: RecordedRequest) => r.messages.length - 1 - r.messages.map((m) => m.role).lastIndexOf('user')
  const at = (ask: string, n: number) => (r: RecordedRequest) => r.lastRole === 'tool' && r.lastUserText.includes(ask) && step(r) === n * 2
  const issueId = (r: RecordedRequest) => /"id\\*":\\*"([0-9a-f-]{36})/.exec(toolText(r))![1]!
  const dyn = (when: (r: RecordedRequest) => boolean, name: string, args: (id: string) => Record<string, unknown>) => {
    let last: RecordedRequest | undefined
    mock.script({ when: (r) => { const ok = when(r); if (ok) last = r; return ok }, reply: { get toolCall() { return { name, args: args(issueId(last!)) } } } })
  }
  mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.includes(ASK1), reply: { toolCall: { name: 'create_issue', args: { title: 'Soạn báo giá' } } } })
  dyn(at(ASK1, 1), 'claim_issue', (id) => ({ issue_id: id }))
  dyn(at(ASK1, 2), 'update_issue', (id) => ({ issue_id: id, status: 'in_progress' }))
  mock.script({ when: at(ASK1, 3), reply: { text: 'Em đã nhận việc soạn báo giá và đang làm.' } })
  mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.includes(ASK2), reply: { toolCall: { name: 'create_issue', args: { title: 'Gọi khách', status: 'in_progress', assignee: 'me' } } } })
  mock.script({ when: at(ASK2, 1), reply: { text: 'Em đã ghi việc gọi khách vào Issues.' } })
}

/**
 * GĐ 4 đợt 2 việc nền (tests/issue-work.spec.ts): lời giao của việc nền → search_history (đọc dữ liệu riêng) → nộp kết quả.
 * Câu đầu trả chậm để thấy "Đang làm".
 */
function scriptIssueWork(mock: MockGateway) {
  const ASK = 'GD4W-E2E kiểm kho máy in'
  const mine = (r: RecordedRequest) => r.lastUserText.includes(ASK)
  mock.script({ when: (r) => r.lastRole === 'user' && mine(r), reply: { toolCall: { name: 'search_history', args: { query: 'máy in' } } }, delayMs: 6_000 })
  mock.script({ when: (r) => r.lastRole === 'tool' && mine(r), reply: { text: 'Kho còn 12 máy in, em đã kiểm xong.' } })
}

/**
 * NC19 Workflow (tests/workflow.spec.ts): lời giao "Đánh giá khiếu nại KN-E2E" làm bot nộp kết quả bằng workflow_result (chuỗi riêng, không ăn lượt của test khác);
 * sau kết quả tool thì báo đã đánh giá xong. Khai báo sau thắng, nên thứ tự: sau tool trước, mở đầu sau.
 */
function scriptWorkflow(mock: MockGateway) {
  const ASK = 'Đánh giá khiếu nại KN-E2E'
  mock.script({ when: (r) => r.lastRole === 'tool' && r.lastUserText.includes(ASK), reply: { text: 'Em đã đánh giá xong.' } })
  mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.includes(ASK), reply: { toolCall: { name: 'workflow_result', args: { fields: { muc_do: 'gấp', so_tien: 450000 } } } } })
}

/**
 * NC24 Workflow đợt 1 (tests/workflow-nc24.spec.ts): bot dựng, rồi sửa nháp qua save_workflow_draft. Mỗi lời nhờ mở bằng một mã riêng:
 * ASK1 dựng "Hạn mức khách NC24" (tìm dòng, đọc kết nối, tính toán, duyệt, ghi qua kết nối), ASK3 dựng "Chặn ghi NC24" (tham số ghi dùng bước sau thẻ duyệt),
 * ASK4 dựng "Thiếu duyệt NC24" (ghi ngay sau khi đọc, không duyệt), ASK2 đọc nháp rồi sửa (đổi số dòng và hệ số, thêm bước báo). Mã quy trình và revision lấy từ kết quả tool trước nên lời gọi dựng lúc trả lời (getter).
 */
const NC24_EMAIL = 'chi@anphat-nc24.vn'
/** Mã cột "Hạn mức" của bảng "Khách NC24" (do spec báo qua /nc24-cot sau khi tạo bảng): đầu ra Tìm dòng khoá theo mã cột. */
let nc24Cot = 'han_muc'
export function setNc24Cot(id: string) { nc24Cot = id }
/**
 * NC25b (tests/workflow-nc25b.spec.ts): người nhờ bot chạy quy trình "Gửi báo giá NC25b" (Được gọi). Bot gọi run_workflow; cửa duyệt luôn hiện thẻ
 * cho người của lượt; duyệt xong thì lần chạy chạy dưới tên người đó, thẻ kết quả hiện trong chat, bot báo lại.
 */
function scriptWorkflowNc25b(mock: MockGateway) {
  const ASK = 'NC25B-E2E chạy báo giá cho Hòa Phát'
  mock.script({ when: (r) => r.lastRole === 'tool' && r.lastUserText.includes(ASK), reply: { text: 'Em đã gửi chạy quy trình Gửi báo giá NC25b cho khách Hòa Phát, quy trình đang chờ duyệt báo giá.' } })
  mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.includes(ASK), reply: { toolCall: { name: 'run_workflow', args: { workflow: 'Gửi báo giá NC25b', inputs: { ten_khach: 'Hòa Phát' } } } } })
}

function scriptWorkflowNc24(mock: MockGateway) {
  const ASK1 = 'NC24-E2E dựng quy trình hạn mức', ASK2 = 'NC24-E2E sửa quy trình hạn mức', ASK3 = 'NC24-E2E dựng quy trình chặn ghi', ASK4 = 'NC24-E2E dựng quy trình thiếu duyệt'
  const raw = (r: RecordedRequest): string => {
    const c = [...r.messages].reverse().find((m) => m.role === 'tool')?.content as unknown
    return typeof c === 'string' ? c : Array.isArray(c) ? c.map((b: { text?: string }) => b.text ?? '').join('') : ''
  }
  const ask = (r: RecordedRequest, t: string) => r.lastUserText.includes(t)
  const S = (ref: string, kind: string, config: Record<string, unknown>) => ({ ref, kind, name: ref, config })
  const E = (from: string, port: string, to: string) => ({ from, port, to })
  const dyn = (when: (r: RecordedRequest) => boolean, build: (r: RecordedRequest) => { name: string; args: Record<string, unknown> }) => {
    let last: RecordedRequest | undefined
    mock.script({ when: (r) => { const ok = when(r); if (ok) last = r; return ok }, reply: { get toolCall() { return build(last!) } } })
  }
  const TRIG = S('Bắt đầu', 'trigger.manual', { fields: [{ key: 'khach', name: 'Khách', type: 'text', required: true }] })
  const READ = (name: string) => S(name, 'connector.call', { connectorId: 'Kho NC24', via: { kind: 'mine' }, op: 'tim_ghi_chu', opKind: 'read', args: { ten: '{{Bắt đầu.khach}}' } })
  const WRITE = (name: string, text: string) => S(name, 'connector.call', { connectorId: 'Kho NC24', via: { kind: 'mine' }, op: 'tao_ghi_chu', opKind: 'write', args: { tieu_de: 'Hạn mức {{Bắt đầu.khach}}', noi_dung: text } })
  // Đề xuất duyệt không chèn biến: thẻ duyệt của save_workflow_draft hiện id bước ngẫu nhiên trong lời đề xuất nên lúc ghi thẻ lệch thẻ đã duyệt (STALE); xem task-17-report.
  const APPROVE = (name: string, proposal: string) => S(name, 'wait.approval', { approvers: [NC24_EMAIL], proposal, choices: [{ key: 'approve', name: 'Duyệt' }, { key: 'reject', name: 'Từ chối' }] })
  const w1 = (limit: number, mult: string, extra: boolean) => ({
    name: 'Hạn mức khách NC24', description: 'Tìm khách trong bảng, tính hạn mức mới, xin duyệt rồi ghi chú qua kho NC24.',
    steps: [TRIG,
      S('Tìm khách', 'table.read', { tableId: 'Khách NC24', match: 'all', filters: [{ column: 'Khách', op: 'eq', value: '{{Bắt đầu.khach}}' }], sort: [], limit, columns: [] }),
      READ('Tra ghi chú cũ'),
      S('Tính hạn mức', 'data.transform', { fields: [
        { key: 'han_moi', name: 'Hạn mức mới', formula: `LÀM_TRÒN({{Tìm khách.first.values.${nc24Cot}}} * ${mult}; 0)` },
        { key: 'ghi_chu', name: 'Ghi chú', formula: 'GHÉP("Nâng hạn mức khách "; {{Bắt đầu.khach}}; " lên "; TIỀN([han_moi]))' }] }),
      APPROVE('Duyệt hạn mức', 'Nâng hạn mức khách lên mức mới?'),
      WRITE('Ghi chú vào kho', '{{Tính hạn mức.ghi_chu}}'),
      ...(extra ? [S('Báo kết quả', 'send.message', { to: 'member', userIds: [NC24_EMAIL], text: 'Đã ghi chú hạn mức cho khách {{Bắt đầu.khach}}.' })] : [])],
    edges: [E('Bắt đầu', 'next', 'Tìm khách'), E('Tìm khách', 'found', 'Tra ghi chú cũ'), E('Tra ghi chú cũ', 'done', 'Tính hạn mức'), E('Tính hạn mức', 'done', 'Duyệt hạn mức'),
      E('Duyệt hạn mức', 'approve', 'Ghi chú vào kho'), ...(extra ? [E('Ghi chú vào kho', 'done', 'Báo kết quả')] : [])],
  })
  const w2 = {
    name: 'Chặn ghi NC24', description: 'Tham số ghi dùng kết quả của bước nằm sau thẻ duyệt nên bị chặn.',
    steps: [TRIG, READ('Tra ghi chú'), APPROVE('Duyệt chặn', 'Cho ghi ghi chú cho khách?'),
      S('Tính sau duyệt', 'data.transform', { fields: [{ key: 'chu', name: 'Chữ', formula: 'GHÉP("Ghi chú cho "; {{Bắt đầu.khach}})' }] }),
      WRITE('Ghi sau duyệt', '{{Tính sau duyệt.chu}}')],
    edges: [E('Bắt đầu', 'next', 'Tra ghi chú'), E('Tra ghi chú', 'done', 'Duyệt chặn'), E('Duyệt chặn', 'approve', 'Tính sau duyệt'), E('Tính sau duyệt', 'done', 'Ghi sau duyệt')],
  }
  const w3 = {
    name: 'Thiếu duyệt NC24', description: 'Ghi qua kết nối ngay sau khi đọc dữ liệu ngoài, không có bước duyệt: kiểm đồ phải chặn khi xuất bản.',
    steps: [TRIG, READ('Tra ghi chú'), WRITE('Ghi thẳng', '{{Tra ghi chú.text}}')],
    edges: [E('Bắt đầu', 'next', 'Tra ghi chú'), E('Tra ghi chú', 'done', 'Ghi thẳng')],
  }
  const guided = (r: RecordedRequest) => r.lastRole === 'tool' && raw(r).includes('tao_ghi_chu')
  const saved = (r: RecordedRequest) => r.lastRole === 'tool' && raw(r).includes('"link"')
  mock.script({ when: (r) => r.lastRole === 'user' && ask(r, ASK1), reply: { toolCall: { name: 'workflow_guide', args: { section: 'connectors' } } } })
  dyn((r) => guided(r) && ask(r, ASK1), () => ({ name: 'save_workflow_draft', args: w1(5, '1.2', false) })) // lúc trả lời: mã cột đã được spec báo
  mock.script({ when: (r) => saved(r) && ask(r, ASK1), reply: { text: 'Em đã dựng nháp quy trình Hạn mức khách NC24, chị mở canvas để xem rồi xuất bản.' } })
  mock.script({ when: (r) => r.lastRole === 'user' && ask(r, ASK3), reply: { toolCall: { name: 'workflow_guide', args: { section: 'connectors' } } } })
  mock.script({ when: (r) => guided(r) && ask(r, ASK3), reply: { toolCall: { name: 'save_workflow_draft', args: w2 } } })
  mock.script({ when: (r) => saved(r) && ask(r, ASK3), reply: { text: 'Em đã dựng nháp quy trình Chặn ghi NC24.' } })
  mock.script({ when: (r) => r.lastRole === 'user' && ask(r, ASK4), reply: { toolCall: { name: 'workflow_guide', args: { section: 'connectors' } } } })
  mock.script({ when: (r) => guided(r) && ask(r, ASK4), reply: { toolCall: { name: 'save_workflow_draft', args: w3 } } })
  mock.script({ when: (r) => saved(r) && ask(r, ASK4), reply: { text: 'Em đã dựng nháp quy trình Thiếu duyệt NC24.' } })
  mock.script({ when: (r) => r.lastRole === 'user' && ask(r, ASK2), reply: { toolCall: { name: 'list_workflows', args: {} } } })
  dyn((r) => r.lastRole === 'tool' && ask(r, ASK2) && raw(r).includes('"lastRun"'), (r) => {
    const rows = JSON.parse(raw(r)) as Array<{ id: string; name: string }>
    return { name: 'get_workflow', args: { workflow_id: rows.find((x) => x.name.includes('Hạn mức khách NC24'))!.id } }
  })
  dyn((r) => r.lastRole === 'tool' && ask(r, ASK2) && raw(r).includes('"steps"') && !raw(r).includes('"link"'), (r) => {
    const g = JSON.parse(raw(r)) as { id: string; revision: number }
    return { name: 'save_workflow_draft', args: { workflow_id: g.id, revision: g.revision, steps: w1(3, '1.5', true).steps, edges: w1(3, '1.5', true).edges } }
  })
  mock.script({ when: (r) => saved(r) && ask(r, ASK2), reply: { text: 'Em đã sửa nháp: tìm tối đa 3 dòng, hệ số 1.5 và thêm bước báo kết quả.' } })
}

/**
 * NC23a Tiện ích chat (tests/chat-utilities.spec.ts). Câu hỏi và lệnh của bot có mã TIC-E2E để không ăn lượt của spec khác (câu chip và "Dùng bản 2" là chuỗi riêng).
 * Bot: hỏi tồn kho (kèm gợi ý của Model phụ), soạn email nhắc công nợ (draft_variants 3 bản), tìm lại mã đơn; sau mốc rẽ nhánh bot kể nó thấy gì.
 * Model phụ: gợi ý bước tiếp (chỉ khi câu hỏi có TIC-E2E) và nháp skill. Khai báo sau thắng, nên lượt Model phụ để cuối.
 */
function scriptTienIchChat(mock: MockGateway) {
  const user = (s: string) => (r: RecordedRequest) => r.lastRole === 'user' && r.lastUserText.includes(s)
  const sys = (r: RecordedRequest) => r.messages.filter((m) => m.role === 'system').map((m) => JSON.stringify(m.content)).join(' ')
  const seen = (r: RecordedRequest, s: string) => JSON.stringify(r.messages).includes(s)
  mock.script({ when: user('TIC-E2E hỏi tồn kho'), reply: { text: 'Tồn kho hiện còn 120 thùng, đủ cho đơn tuần này.' } })
  mock.script({ when: user('Tóm tắt tồn kho theo kho'), reply: { text: 'Tồn kho theo kho: Kho A còn 70 thùng, Kho B còn 50 thùng.' } })
  mock.script({ when: user('TIC-E2E tìm lại mã đơn DH-7781'), reply: { text: 'Đơn DH-7781 của khách Hòa Phát đã giao hôm qua.' } })
  // Sau rẽ nhánh: bot kể thấy gì. Có câu sau mốc thì "LẪN", chỉ có câu tồn kho thì "NHỚ".
  mock.script({ when: user('TIC-E2E nhắc lại câu trước'), reply: { text: 'Em không thấy tin nào trước đó.' } })
  mock.script({ when: (r) => user('TIC-E2E nhắc lại câu trước')(r) && seen(r, 'Tồn kho hiện còn 120 thùng'), reply: { text: 'NHỚ: mình đang nói về tồn kho 120 thùng.' } })
  mock.script({ when: (r) => user('TIC-E2E nhắc lại câu trước')(r) && seen(r, 'Tóm tắt tồn kho theo kho'), reply: { text: 'LẪN: em thấy cả câu tóm tắt theo kho.' } })
  mock.script({ when: user('TIC-E2E soạn email nhắc công nợ'), reply: { toolCall: { name: 'draft_variants', args: {
    type: 'email', title: 'Nhắc công nợ tháng 11', to: 'ketoan@hoaphat.vn',
    variants: [
      { label: 'Lịch sự', subject: 'Nhắc thanh toán công nợ tháng 11', body: 'Kính gửi quý khách,\n\nBên em xin nhắc khoản công nợ tháng 11 là 45.000.000đ. Mong quý khách sắp xếp thanh toán trước ngày 15.\n\nTrân trọng.' },
      { label: 'Thân mật', subject: 'Chị ơi, nhắc công nợ tháng 11', body: 'Chào chị,\n\nEm nhắc nhẹ khoản công nợ tháng 11 là 45.000.000đ, chị chuyển giúp em trước ngày 15 nhé.\n\nCảm ơn chị.' },
      { label: 'Gấp', subject: 'Công nợ tháng 11 sắp quá hạn', body: 'Kính gửi quý khách,\n\nKhoản công nợ tháng 11 (45.000.000đ) sắp quá hạn. Đề nghị thanh toán trong 2 ngày tới.\n\nTrân trọng.' },
    ] } } } })
  mock.script({ when: (r) => r.lastRole === 'tool' && r.lastUserText.includes('TIC-E2E soạn email nhắc công nợ'), reply: { text: 'Em đã soạn 3 bản nháp, chị chọn một bản nhé.' } })
  mock.script({ when: user('Dùng bản 2 (Thân mật)'), reply: { text: 'Em sẽ dùng bản 2 để gửi khách Hòa Phát, chị duyệt khi em hỏi.' } })
  // Model phụ: ghi chú bàn giao của rẽ nhánh (khai báo sau lượt của NC17 vì cùng mốc <doan_tro_chuyen>), gợi ý, nháp skill.
  mock.script({ when: (r) => seen(r, '<doan_tro_chuyen>') && seen(r, 'TIC-E2E hỏi tồn kho'), reply: { text: JSON.stringify({ lines: ['Người dùng hỏi tồn kho, bot báo còn 120 thùng'] }) } })
  mock.script({ when: (r) => sys(r).includes('Bạn gợi ý cho người dùng Aris') && r.lastUserText.includes('TIC-E2E hỏi tồn kho'),
    reply: { text: JSON.stringify({ items: ['Tóm tắt tồn kho theo kho', 'Lập lịch nhắc nhập hàng'] }) } })
  // Lượt chip (câu người không có mã TIC-E2E): Model phụ trả JSON hợp lệ không có gợi ý, nên chip biến mất vì thiết kế chứ không vì parse hỏng.
  mock.script({ when: (r) => sys(r).includes('Bạn gợi ý cho người dùng Aris') && r.lastUserText.includes('Tóm tắt tồn kho theo kho'), reply: { text: JSON.stringify({ items: [] }) } })
  mock.script({ when: (r) => sys(r).includes('Bạn soạn nháp skill cho Aris') && r.lastUserText.includes('TIC-E2E'),
    reply: { text: JSON.stringify({ name: 'bao-cao-ton-kho', description: 'Báo cáo tồn kho hiện tại cho đơn trong tuần.', body: '1. Lấy số tồn kho hiện tại theo từng kho.\n2. So với đơn cần giao trong tuần.\n3. Báo {số thùng} còn lại cho {người nhận}.' }) } })
}

/**
 * NC23b Hỏi ngang (tests/side-ask.spec.ts). Lượt chính "HN-E2E chạy lâu" dừng 14 giây sau chunk đầu để người dùng kịp hỏi ngang giữa chừng.
 * Lời gọi hỏi ngang không có x-aris-run-id nhưng header đó không tới được model giả (đi qua gateway), nên nhận ra theo lời nhắc SIDE_PROMPT
 * (lượt chính không bao giờ chứa lời nhắc này vì hỏi ngang không ghi vào session).
 */
function scriptHoiNgang(mock: MockGateway) {
  // SIDE_PROMPT chép từ apps/runtime/bridge/side.js. Chỉ xét tin cuối có lời nhắc (câu đang hỏi), không xét cặp cũ, nên thứ tự khai báo không quan trọng.
  const side = (r: RecordedRequest, q: string) => { const cur = [...r.messages].reverse().find((m) => JSON.stringify(m.content).includes('Đây là câu hỏi ngang của người dùng')); return !!cur && JSON.stringify(cur.content).includes(q) }
  mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.includes('HN-E2E chạy lâu') && !JSON.stringify(r.messages).includes('Đây là câu hỏi ngang'),
    reply: { text: 'Em đã soạn xong báo cáo tồn kho tuần này, tổng cộng 120 thùng.' }, pauseAfterFirstChunkMs: 14_000 })
  mock.script({ when: (r) => side(r, 'HN-E2E đang làm gì'), reply: { text: 'Bot đang soạn báo cáo tồn kho, chưa xong.' } })
  mock.script({ when: (r) => side(r, 'HN-E2E hỏi tiếp'), reply: { text: 'Báo cáo đang ở bước tổng hợp số thùng theo kho.' } })
  // Model cứ gọi tool: lần đầu và lần gọi lại đều tool_call nên hiện câu lỗi `tool`.
  mock.script({ when: (r) => side(r, 'HN-E2E gọi tool'), reply: { toolCall: { name: 'list_files', args: {} } } })
  // Chờ lâu để kịp bấm Huỷ.
  mock.script({ when: (r) => side(r, 'HN-E2E hỏi rồi huỷ'), reply: { text: 'Đang nghĩ câu trả lời rất dài cho câu hỏi này.' }, pauseAfterFirstChunkMs: 60_000 })
}

/**
 * Khung Trò chuyện (tests/chat-frame.spec.ts): tin bot có bảng và khối mã, thẻ hỏi người, hai bot nhóm cùng treo giữa lượt để kịp chụp.
 * Đăng ký sau scriptGroup để đè kịch bản "tổng hợp giúp số đơn".
 */
function scriptChatFrame(mock: MockGateway) {
  mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.includes('CF-E2E bảng tồn kho'),
    reply: { text: '### Tồn kho tuần này\n\nKho **Bình Dương** còn nhiều nhất, xem [sổ kho](https://example.com/so-kho) để đối chiếu.\n\n| Mã hàng | Tên hàng | Kho Bình Dương | Kho Thủ Đức | Giá trị tồn (đồng) |\n|---|---|---|---|---|\n| BG-160 | Bàn gỗ sồi 1m6 | 70 | 12 | 369.000.000 |\n| GT-02 | Ghế tựa lưng cao | 45 | 30 | 90.000.000 |\n\n- Cần nhập thêm ghế trước ngày 15\n- Bàn đủ bán hết tháng\n\n```ts\nconst reorder = stock.filter((item) => item.quantity < item.minimum).map((item) => item.code)\n```' } })
  mock.script({ when: (r) => r.lastRole === 'tool' && r.lastUserText.includes('CF-E2E hỏi phần lương'), reply: { text: 'Dạ, công ty trả lương vào ngày 5 hằng tháng.' } })
  mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.includes('CF-E2E hỏi phần lương'), reply: { toolCall: { name: 'ask_user', args: { question: 'Chị muốn em xem phần nào?', options: ['Bảng lương', 'Ngày trả lương'], allowText: true } } } })
  for (const [bot, text] of [['Hà', 'Bên Hà đang đếm đơn đã giao trong tháng 10.'], ['Mai', 'Mai đang kiểm phía thanh toán.']] as const) {
    mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.includes(`bạn là ${bot}.]`) && r.lastUserText.includes('CF-E2E cùng làm'), pauseAfterFirstChunkMs: 120_000, reply: { text } })
  }
  // Ghi chú bàn giao: lời nhắc chứa cả đoạn chat nên khai sau các lượt trên, kẻo kịch bản của lượt cũ nhận mất.
  mock.script({ when: (r) => JSON.stringify(r.messages).includes('<doan_tro_chuyen>') && JSON.stringify(r.messages).includes('vẽ doanh thu 6 tháng của ba chi nhánh giúp chị'),
    reply: { text: JSON.stringify({ lines: ['Đã gửi bảng tồn kho tuần này', 'Đã vẽ doanh thu 6 tháng của ba chi nhánh'] }) } })
}

export default async function globalSetup() {
  const mock = await startMockGateway({ chunkDelayMs: 25 })
  mock.script({ when: (r) => r.lastUserText === 'kể chuyện dài', reply: { text: 'Ngày xửa ngày xưa, ở công ty An Phát có một bot tên Aris rất chăm chỉ. '.repeat(6) } })
  mock.script({ when: (r) => r.lastUserText.includes('tổng hợp đơn trễ'), reply: { text: '### Kết quả\n\n- một\n- hai\n\n```ts\nconst a = 1\n```' } })
  mock.script({ when: (r) => r.lastUserText.includes('uploads/'), reply: { text: 'Đã đọc tệp trong uploads/ ạ.' } })
  // Chuỗi model: câu này làm mock-a trả 503 nên bot chuyển sang model sau; câu kia làm mọi model lỗi.
  mock.script({ when: (r) => r.model === 'mock-a' && r.lastUserText === 'hỏng model đầu', reply: { status: 503 } })
  mock.script({ when: (r) => r.lastUserText === 'hỏng cả chuỗi', reply: { status: 503 } })
  scriptGroup(mock)
  scriptWatch(mock)
  scriptThread(mock)
  scriptMultiApprover(mock)
  scriptConnect(mock)
  scriptPlot(mock)
  scriptSkills(mock)
  scriptGuest(mock)
  scriptNc3(mock)
  scriptSealed(mock)
  scriptPromise(mock)
  scriptApps(mock)
  scriptNc17(mock)
  scriptPhienBan(mock)
  improveScript(mock)
  scriptTables(mock)
  scriptIssues(mock)
  scriptIssueWork(mock)
  scriptWorkflow(mock)
  scriptWorkflowNc24(mock)
  scriptWorkflowNc25b(mock)
  scriptTienIchChat(mock)
  scriptHoiNgang(mock)
  scriptChatFrame(mock)
  // NC6 Kho kiến thức (tests/knowledge-base.spec.ts): bot gọi kb_search rồi trả lời trích [1] (đoạn đầu tiên tìm được).
  const KB_ASK = 'nghỉ phép năm được mấy ngày'
  mock.script({ when: (r) => r.lastRole === 'tool' && r.lastUserText.includes(KB_ASK), reply: { text: 'Nhân viên chính thức được nghỉ 12 ngày phép năm có hưởng lương [1].' } })
  mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.includes(KB_ASK), reply: { toolCall: { name: 'kb_search', args: { query: 'nghỉ phép năm' } } } })
  // NC6d Kho có lỗ hổng (tests/kb-gaps.spec.ts): câu ngoài tài liệu → kb_search → "không tìm thấy" (không có [n]);
  // Model phụ (request không stream, có <gap_questions>) trả nháp FAQ không chỗ trống; sau khi nháp vào Kho, hỏi lại thì kb_search thấy nháp và bot trích [1].
  const GAP_ASK = 'làm việc từ xa được mấy ngày'
  const toolSaw = (r: RecordedRequest, s: string) => r.messages.some((m) => m.role === 'tool' && JSON.stringify(m.content).includes(s))
  mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.includes(GAP_ASK), reply: { toolCall: { name: 'kb_search', args: { query: 'làm việc từ xa mấy ngày' } } } })
  mock.script({ when: (r) => r.lastRole === 'tool' && r.lastUserText.includes(GAP_ASK), reply: { text: 'Không tìm thấy trong tài liệu.' } })
  mock.script({ when: (r) => r.lastRole === 'tool' && r.lastUserText.includes(GAP_ASK) && toolSaw(r, 'tối đa 2 ngày mỗi tuần'), reply: { text: 'Nhân viên được làm việc từ xa tối đa 2 ngày mỗi tuần [1].' } })
  mock.script({ when: (r) => r.body.stream !== true && r.lastUserText.includes('<gap_questions>'),
    reply: { text: JSON.stringify({ covered_by: null, title: 'Làm việc từ xa được mấy ngày', body: '## Làm việc từ xa được mấy ngày\n\nNhân viên được làm việc từ xa tối đa 2 ngày mỗi tuần, báo trước cho quản lý một ngày.' }) } })
  // NC6b Thủ thư (tests/librarian.spec.ts): lời gọi lập chủ đề và viết trang của model phụ, khớp theo câu mở đầu lời nhắc (apps/runtime/src/kb/librarian/prompt.ts).
  const LIBRARIAN_JSON = (o: unknown) => JSON.stringify(o)
  mock.script({ when: (r) => JSON.stringify(r).includes('chia các nguồn thành chủ đề'), reply: { text: LIBRARIAN_JSON({ topics: [{ title: 'Chế độ nghỉ phép', summary: 'Số ngày phép năm', sources: ['s1'] }] }) } })
  // Lần hai (đã có trang p1): gán nguồn vào trang có sẵn.
  mock.script({ when: (r) => JSON.stringify(r).includes('chia các nguồn thành chủ đề') && JSON.stringify(r).includes('p1 · '), reply: { text: LIBRARIAN_JSON({ topics: [{ title: 'Chế độ nghỉ phép', summary: 'Số ngày phép năm', sources: ['s1'], page: 'p1' }] }) } })
  mock.script({ when: (r) => JSON.stringify(r).includes('Viết trang wiki tiếng Việt cho chủ đề') && !JSON.stringify(r).includes('kb_trang_hien_tai'),
    reply: { text: LIBRARIAN_JSON({ title: 'Chế độ nghỉ phép', summary: 'Số ngày phép năm', body: '## Nghỉ phép năm\nMỗi nhân viên có 12 ngày phép năm [1].', conflicts: [] }) } })
  mock.script({ when: (r) => JSON.stringify(r).includes('Viết trang wiki tiếng Việt cho chủ đề') && JSON.stringify(r).includes('kb_trang_hien_tai'),
    reply: { text: LIBRARIAN_JSON({ title: 'Chế độ nghỉ phép', summary: 'Số ngày phép năm', body: '## Nghỉ phép năm\nMỗi nhân viên có 14 ngày phép năm [1].', conflicts: [] }) } })
  // Hỏi bot sau khi có trang: bot gọi kb_search, trả lời trích [1].
  mock.script({ when: (r) => r.lastRole === 'tool' && r.lastUserText.includes('THU_THU_HOI'), reply: { text: 'Mỗi nhân viên có 14 ngày phép năm [1].' } })
  mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.includes('THU_THU_HOI'), reply: { toolCall: { name: 'kb_search', args: { query: 'Nghỉ phép năm nhân viên 14 ngày' } } } })
  // GĐ 6E1 chế độ Thành viên (tests/bot-channels.spec.ts): Minh nhờ gửi báo giá, bot gọi write_file (cần duyệt ở chế độ Hỏi), duyệt xong thì báo lại.
  mock.script({ when: (r) => r.lastRole === 'tool' && r.lastUserText.includes('Gửi báo giá cho chị Hạnh'), reply: { text: 'Em đã lưu báo giá cho chị Hạnh ạ.' } })
  mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.includes('Gửi báo giá cho chị Hạnh'), reply: { toolCall: { name: 'write_file', args: { path: 'bao-gia-chi-hanh.txt', content: 'Báo giá áo thun: 150.000đ' } } } })
  // Giọng (tests/voice-settings.spec.ts): bot gọi create_speech thật; runtime gọi server giọng giả và gửi tệp mp3 vào chat.
  mock.script({ when: (r) => r.lastRole === 'tool' && r.lastUserText.includes('tạo bản tin giọng nói'), reply: { text: 'Em đã tạo bản tin, chị bấm phát để nghe.' } })
  mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.includes('tạo bản tin giọng nói'), reply: { toolCall: { name: 'create_speech', args: { text: 'Bản tin sáng nay: doanh thu tuần tăng mười hai phần trăm.', filename: 'ban-tin-sang' } } } })
  const voice = await startFakeVoice()
  process.env.ARIS_E2E_VOICE_URL = voice.url
  process.env.ARIS_E2E_VOICE_KEY = voice.key
  const stopConnect = await startConnectFakes()
  const chatgpt = await startFakeChatgpt({ autoApprove: true })
  process.env.ARIS_CHATGPT_AUTH_URL = chatgpt.authUrl
  process.env.ARIS_CHATGPT_BASE_URL = chatgpt.baseUrl
  const xai = await startFakeXai()
  xai.approve()
  process.env.ARIS_XAI_AUTH_URL = xai.url
  process.env.ARIS_XAI_BASE_URL = xai.url
  const gh = await startFakeCopilot()
  gh.approve()
  process.env.ARIS_CHATGPT_SIGNIN = '1'
  process.env.ARIS_SUPERGROK_SIGNIN = '1'
  process.env.ARIS_COPILOT_SIGNIN = '1'
  // Các CLI chỉ có CLI giả để kiểm: cho hiện đủ để chụp màn hình.
  process.env.ARIS_AGENT_UNMEASURED = '1'
  process.env.ARIS_GITHUB_URL = gh.url
  process.env.ARIS_GITHUB_API_URL = gh.url
  process.env.ARIS_COPILOT_BASE_URL = gh.url
  // Telegram giả cho kênh Chăm sóc khách (tests/customer-care-inbox.spec.ts); test điều khiển qua HTTP /_ctl/*.
  const tg = await startFakeTelegram()
  process.env.ARIS_E2E_TG_URL = tg.url
  process.env.ARIS_E2E_TG_TOKEN = tg.token
  // GĐ 6E3: hai bot Telegram cùng máy giả (cùng địa chỉ API, khác token) cho phòng nhóm.
  const MAI = { token: '7000000003:AAE-gia-e2e-token-khong-dung-that-0003', username: 'mai_anphat_bot', name: 'Mai An Phát', id: 7000000003 }
  const TIN = { token: '7000000004:AAE-gia-e2e-token-khong-dung-that-0004', username: 'tin_kythuat_bot', name: 'Tín Kỹ thuật', id: 7000000004 }
  tg.addBot(MAI); tg.addBot(TIN)
  process.env.ARIS_E2E_TG_MAI = MAI.token
  process.env.ARIS_E2E_TG_TIN = TIN.token
  // GĐ 6E1: Zalo Bot giả là máy chủ riêng của test; Slack (3451) và Lark (3452) giả chạy trong tiến trình channels, điều khiển qua /_ctl/*.
  const zb = await startFakeZaloBot()
  process.env.ARIS_E2E_ZB_URL = zb.url
  process.env.ARIS_E2E_ZB_TOKEN = zb.token
  process.env.ARIS_E2E_SLACK_URL = 'http://127.0.0.1:3451'
  process.env.ARIS_E2E_LARK_URL = 'http://127.0.0.1:3452'
  // GĐ 6E2: Meta và Zalo OA giả là máy chủ riêng của test; test điều khiển qua /_ctl/*.
  const meta = await startFakeMeta()
  const zo = await startFakeZaloOa()
  process.env.ARIS_E2E_META_URL = meta.url
  process.env.ARIS_E2E_ZO_URL = zo.apiUrl
  // NC6c: website giả (đồng bộ Kho kiến thức). Test đổi nội dung qua /_ctl/set; tên miền kho.test.vn trỏ về 127.0.0.1 trong runtime.
  const pages = new Map<string, string>([
    ['/ho-tro', '<html><head><title>Hỗ trợ</title></head><body><main><h1>Hỗ trợ</h1><p>Hướng dẫn cho khách hàng.</p><a href="/ho-tro/lap-dat">Lắp đặt</a></main></body></html>'],
    ['/ho-tro/lap-dat', '<html><head><title>Lắp đặt</title></head><body><main>Bước 1: tháo nắp lọc</main></body></html>'],
  ])
  const site = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x')
    if (u.pathname === '/_ctl/set') { pages.set(u.searchParams.get('path') ?? '', u.searchParams.get('body') ?? ''); res.end('ok'); return }
    const body = pages.get(u.pathname)
    if (body === undefined) { res.statusCode = 404; res.end('not found'); return }
    res.setHeader('content-type', 'text/html; charset=utf-8'); res.end(body)
  })
  await new Promise<void>((ok) => site.listen(0, '127.0.0.1', ok))
  const sitePort = (site.address() as AddressInfo).port
  process.env.ARIS_E2E_SITE = `http://kho.test.vn:${sitePort}`
  // NC4 Kênh Email (tests/email-channel.spec.ts): máy chủ thư giả IMAP/SMTP thường trên 127.0.0.1; channels cần ARIS_MAIL_ALLOW_PRIVATE=1 mới nối được địa chỉ vòng lặp.
  // Test điều khiển thư và đọc các lượt khách tới model qua HTTP (ARIS_E2E_MAIL_CTL), vì đối tượng nằm ở tiến trình globalSetup.
  const fm = await startFakeMail({ user: 'hotro@anphat.vn', pass: 'mat-khau-ung-dung-e2e' })
  process.env.ARIS_MAIL_ALLOW_PRIVATE = '1'
  const mailCtl = createServer(async (req, res) => {
    const u = new URL(req.url ?? '/', 'http://x')
    const json = (v: unknown) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(v)) }
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    const body = Buffer.concat(chunks)
    try {
      if (u.pathname === '/info') return json({ host: fm.host, imapPort: fm.imapPort, smtpPort: fm.smtpPort, user: fm.user, pass: fm.pass })
      if (u.pathname === '/deliver') return json({ uid: fm.deliver(u.searchParams.get('folder') ?? 'INBOX', body) })
      if (u.pathname === '/sent') return json(fm.sent().map((m) => ({ from: m.from, to: m.to, raw: m.raw.toString('utf8') })))
      if (u.pathname === '/smtp-pass') { fm.setSmtpPass(u.searchParams.get('p') || null); return json({ ok: true }) }
      // GĐ 3 đợt 4 (tests/sealed-chat.spec.ts): mọi lời gọi model có chuỗi `q`, kèm tên tool được đưa cho model và kết quả tool.
      if (u.pathname === '/sealed-requests') return json(mock.requests.filter((r) => JSON.stringify(r.body).includes(u.searchParams.get('q')!)).map((r) => ({ tools: r.toolNames, results: r.messages.filter((m) => m.role === 'tool').map((m) => JSON.stringify(m.content)) })))
      if (u.pathname === '/guest-requests') return json(mock.requests.filter((r) => r.lastRole === 'user' && r.lastUserText.includes('<guest_message')).map((r) => r.lastUserText))
      res.writeHead(404); res.end()
    } catch (e) { res.writeHead(500); res.end(String(e)) }
  })
  await new Promise<void>((ok) => mailCtl.listen(0, '127.0.0.1', ok))
  process.env.ARIS_E2E_MAIL_CTL = `http://127.0.0.1:${(mailCtl.address() as AddressInfo).port}`
  // NC25b Task 8: quét Email tới 2 giây một lần thay vì 5 phút (tests/workflow-nc25b-email.spec.ts). Workflow không có Email tới thì lượt quét không làm gì.
  process.env.ARIS_WORKFLOW_MAIL_MS ??= '2000'
  const stack = await startStack({ apiPort: 3411, kbSyncWebHosts: `kho.test.vn:${sitePort}`, runtimePort: 3412, webPort: 5191, telegramApiUrl: tg.url, zaloFakePort: 3449, zaloBotApiUrl: zb.url, slackFakePort: 3451, larkFakePort: 3452,
    meta: { appId: meta.appId, appSecret: meta.appSecret, verifyToken: meta.verifyToken, graphUrl: meta.url, dialogUrl: meta.dialogUrl },
    zaloOa: { appId: zo.appId, appSecret: zo.appSecret, oauthUrl: zo.oauthUrl, apiUrl: zo.apiUrl } })
  meta.webhookUrl = `${stack.channelsUrl}/hook/meta`
  zo.webhookUrl = `${stack.channelsUrl}/hook/zalo-oa`
  process.env.ARIS_E2E_ZALO_URL = 'http://127.0.0.1:3449'
  process.env.ARIS_E2E_WEB = stack.webUrl
  process.env.ARIS_E2E_DB = stack.ownerUrl
  process.env.ARIS_E2E_MOCK = mock.url
  process.env.ARIS_E2E_OUTBOX = stack.outboxFile
  return async () => { if (process.env.ARIS_E2E_LOGS) (await import('node:fs')).writeFileSync(process.env.ARIS_E2E_LOGS, stack.logs()); await stack.stop(); await mock.close(); await chatgpt.close(); await xai.close(); await gh.close(); await stopConnect(); await voice.close(); await tg.close(); await zb.close(); await meta.close(); await zo.close(); site.close(); mailCtl.close(); await fm.close() }
}
