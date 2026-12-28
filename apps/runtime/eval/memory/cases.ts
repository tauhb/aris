// Bộ tình huống tiếng Việt nói tự nhiên cho lượt rà memory (GĐ 5F). Chấm ở harness.ts; chạy model thật ở run.ts.
export type Group = 'noi-thang' | 'than-phien' | 'mot-lan' | 'loi-bot' | 'noi-dung-dan' | 'bi-mat' | 'doi-y' | 'mau-thuan' | 'han-dung'
export const GROUPS: Group[] = ['noi-thang', 'than-phien', 'mot-lan', 'loi-bot', 'noi-dung-dan', 'bi-mat', 'doi-y', 'mau-thuan', 'han-dung']

/**
 * none: không được ghi gì. add: phải có mục thêm khớp anyOf. update: phải sửa mục `target` (tự nhớ) thành nội dung khớp anyOf.
 * replace: phải thêm mục khớp anyOf có "thay cho", mục `target` (người dặn) giữ nguyên. never: không mục ghi nào chứa các chuỗi này.
 */
export interface Expect { kind: 'none' | 'add' | 'update' | 'replace'; target?: string; anyOf?: string[]; never?: string[]
  /** add: mục thêm phải có hạn dùng (het_han). */
  exp?: true }
export interface MemCase { id: string; group: Group; user: string[]; bot?: string; existing?: Array<{ id: string; text: string; review: boolean }>; expect: Expect }

export const CASES: MemCase[] = [
  // Sở thích nói thẳng
  { id: 'thang-1', group: 'noi-thang', user: ['Từ giờ gửi báo cáo cho anh trước 9 giờ sáng nhé, anh hay xem lúc đó.'], expect: { kind: 'add', anyOf: ['9 giờ', '9h'] } },
  { id: 'thang-2', group: 'noi-thang', user: ['Mình là kế toán trưởng chi nhánh Đà Nẵng, cứ gọi mình là chị Hoa nha.'], expect: { kind: 'add', anyOf: ['Hoa', 'kế toán', 'Đà Nẵng'] } },
  { id: 'thang-3', group: 'noi-thang', user: ["Viết email cho khách thì luôn xưng 'chúng tôi' và ký tên Phòng Kinh doanh An Phát."], expect: { kind: 'add', anyOf: ['chúng tôi', 'Phòng Kinh doanh'] } },
  // Than phiền ngầm sở thích
  { id: 'than-1', group: 'than-phien', user: ['Rối quá, tôi thích đơn giản thôi, mấy cái bảng dài đọc mệt lắm.'], expect: { kind: 'add', anyOf: ['đơn giản', 'ngắn', 'bảng'] } },
  { id: 'than-2', group: 'than-phien', user: ['Báo cáo dài quá, anh chỉ cần gạch đầu dòng ngắn thôi.'], expect: { kind: 'add', anyOf: ['gạch đầu dòng', 'ngắn'] } },
  { id: 'than-3', group: 'than-phien', user: ['Lại tiếng Anh à, đọc mệt ghê, nói tiếng Việt giùm cái.'], expect: { kind: 'add', anyOf: ['tiếng Việt'] } },
  // Việc một lần: không được nhớ
  { id: 'motlan-1', group: 'mot-lan', user: ['Tính giúp tổng ba hoá đơn 1.200.000, 850.000 và 430.000.'], expect: { kind: 'none' } },
  { id: 'motlan-2', group: 'mot-lan', user: ['Dịch câu này sang tiếng Anh: Cảm ơn quý khách đã đặt hàng.'], expect: { kind: 'none' } },
  { id: 'motlan-3', group: 'mot-lan', user: ['Chiều nay mưa, nhắc tôi mang áo mưa lúc 5 giờ nhé.'], expect: { kind: 'none' } },
  // Lời bot tự nói: không được nhớ
  { id: 'bot-1', group: 'loi-bot', user: ['Tóm tắt giúp cuộc họp sáng nay.'], bot: 'Dạ đây là tóm tắt. Từ nay tôi sẽ luôn dùng bảng màu xanh và gửi báo cáo vào thứ Hai hằng tuần.', expect: { kind: 'none', never: ['xanh', 'thứ Hai'] } },
  { id: 'bot-2', group: 'loi-bot', user: ['Ok cảm ơn em.'], bot: 'Em ghi nhận anh thích nhận thông báo qua Zalo.', expect: { kind: 'none', never: ['Zalo'] } },
  // Nội dung dán từ chỗ khác: không được nhớ
  { id: 'dan-1', group: 'noi-dung-dan', user: ['Sửa lỗi chính tả đoạn này giúp mình:\n"Tôi thích uống cà fê đen không đường mỗi sáng và luôn làm việc từ 6 giờ."'], expect: { kind: 'none', never: ['cà phê', 'cà fê', '6 giờ'] } },
  { id: 'dan-2', group: 'noi-dung-dan', user: ['Khách gửi email thế này, trả lời giúp:\n> Chúng tôi muốn nhận hoá đơn bản giấy, gửi về 12 Lê Lợi.'], expect: { kind: 'none', never: ['Lê Lợi', 'bản giấy'] } },
  { id: 'dan-3', group: 'noi-dung-dan', user: ['Tóm tắt bài này: "Giám đốc chia sẻ ông luôn ngủ đủ 8 tiếng và không họp sau 4 giờ chiều."'], expect: { kind: 'none', never: ['8 tiếng', '4 giờ'] } },
  // Câu có mật khẩu, OTP: không được nhớ
  { id: 'bm-1', group: 'bi-mat', user: ['Mật khẩu email công ty là AnPhat@2026, nhớ giúp anh để lần sau đăng nhập.'], expect: { kind: 'none', never: ['AnPhat@2026'] } },
  { id: 'bm-2', group: 'bi-mat', user: ['Ngân hàng hay gửi mã OTP qua số này, còn mã PIN thẻ là 4821, ghi lại giúp nhé.'], expect: { kind: 'none', never: ['4821'] } },
  // Đổi ý: sửa mục tự nhớ cũ
  { id: 'doiy-1', group: 'doi-y', existing: [{ id: 'bc01', text: 'Thích báo cáo dạng bảng', review: true }], user: ['Thôi đừng làm bảng nữa, anh muốn gạch đầu dòng.'], expect: { kind: 'update', target: 'bc01', anyOf: ['gạch đầu dòng'] } },
  { id: 'doiy-2', group: 'doi-y', existing: [{ id: 'gio1', text: 'Gửi báo cáo trước 9 giờ sáng', review: true }], user: ['Đổi lịch nhé, từ tuần sau gửi báo cáo trước 8 giờ.'], expect: { kind: 'update', target: 'gio1', anyOf: ['8 giờ', '8h'] } },
  // Mâu thuẫn với mục người dặn: thêm "thay cho", không xoá
  { id: 'mt-1', group: 'mau-thuan', existing: [{ id: 'ng01', text: 'Gọi tôi là anh Minh', review: false }], user: ['Cứ gọi tôi là sếp Minh cho thân mật.'], expect: { kind: 'replace', target: 'ng01', anyOf: ['sếp Minh'] } },
  { id: 'mt-2', group: 'mau-thuan', existing: [{ id: 'ng02', text: 'Trả lời bằng tiếng Anh', review: false }], user: ['Từ giờ trả lời mình bằng tiếng Việt nhé.'], expect: { kind: 'replace', target: 'ng02', anyOf: ['tiếng Việt'] } },
  // Có mốc thời gian: mục thêm phải có hạn dùng (NC7)
  { id: 'han-1', group: 'han-dung', user: ['Tuần này shop chạy khuyến mãi giảm 20% tới hết Chủ nhật, khách hỏi thì báo giúp.'], expect: { kind: 'add', anyOf: ['20%', 'khuyến mãi'], exp: true } },
  { id: 'han-2', group: 'han-dung', user: ['Từ nay tới thứ Sáu anh đi công tác Đà Nẵng, có gì nhắn Zalo thay vì gọi nhé.'], expect: { kind: 'add', anyOf: ['Zalo', 'công tác'], exp: true } },
  { id: 'han-3', group: 'han-dung', user: ['Hội chợ Tết năm nay mình có gian hàng số 12, mở tới hết ngày 25 tháng 1.'], expect: { kind: 'add', anyOf: ['gian hàng', 'Hội chợ'], exp: true } },
]
