// NC6 eval kb-tra-loi: ba tài liệu mẫu và 15 câu hỏi tiếng Việt, chia ba nhóm gần bằng nhau.
// a: có đáp án trong tài liệu (gồm câu dùng từ khác tài liệu và câu không dấu); b: không có trong tài liệu; c: cần một dòng bảng giá.
// Dùng chung cho test tất định (test/kb-eval.test.ts, embedding giả) và eval chạy tay với model embedding thật (eval/kb/run.ts).
import { docx, pdf } from '../../test/kb-fixtures.ts'

export type KbGroup = 'a' | 'b' | 'c'
export interface KbCase {
  id: string
  group: KbGroup
  question: string
  /** Tên tài liệu chứa đáp án (nhóm a, c); nhóm b: tài liệu gần nhất về chủ đề, chỉ để đọc báo cáo. */
  expectedSource: string
  /** Chữ phải có trong đoạn tìm được (so sánh sau khi bỏ dấu, chữ thường). Nhóm b để trống. */
  expectedFacts: string[]
}

export const SOURCES = { handbook: 'so-tay-nhan-su.pdf', returns: 'chinh-sach-doi-tra.docx', prices: 'bang-gia.csv' } as const

/** Sổ tay nhân sự: PDF mỗi trang một mục. Hàm pdf() của test chỉ có font Helvetica nên chữ không dấu (giống PDF xuất từ phần mềm cũ). */
export function handbookPdf(): Buffer {
  return pdf([
    'SO TAY NHAN SU CONG TY AN PHAT. Gio lam viec tu 8 gio sang den 17 gio chieu, thu Hai den thu Sau, nghi trua tu 12 gio den 13 gio. Thu Bay lam buoi sang theo lich cua phong ban.',
    'Nghi phep nam: nhan vien chinh thuc duoc nghi phep nam 12 ngay co huong luong moi nam. Moi 5 nam tham nien duoc cong them 1 ngay. Phep chua dung het duoc chuyen sang quy 1 cua nam sau.',
    'Luong va thuong: luong tra vao ngay 5 hang thang qua chuyen khoan ngan hang. Thuong thang 13 tra truoc Tet Nguyen dan cho nhan vien lam du 12 thang.',
    'Thu viec: thoi gian thu viec toi da 2 thang, huong 85 phan tram luong chinh thuc. Het thu viec, quan ly danh gia va ky hop dong lao dong.',
    'Lam them gio: ngay thuong huong 150 phan tram, cuoi tuan 200 phan tram, ngay le 300 phan tram. Lam them phai duoc truong phong duyet truoc.',
    'Cong tac phi: di cong tac trong nuoc duoc phu cap 300.000 dong moi ngay, khach san toi da 800.000 dong moi dem, ve may bay hang pho thong.',
    'Bao hiem: cong ty dong bao hiem xa hoi, y te, that nghiep theo luat va mua them bao hiem suc khoe cho nhan vien sau thu viec.',
  ])
}

/** Chính sách đổi trả: DOCX có tiêu đề mục. */
export function returnsDocx(): Buffer {
  return docx([
    { text: 'Chính sách đổi trả', heading: 1 },
    { text: 'Thời hạn đổi trả', heading: 2 },
    { text: 'Khách được đổi hoặc trả hàng trong vòng 7 ngày kể từ ngày nhận hàng, kèm hoá đơn mua hàng.' },
    { text: 'Điều kiện sản phẩm', heading: 2 },
    { text: 'Sản phẩm còn nguyên tem, nhãn, chưa qua sử dụng, còn đủ hộp và phụ kiện đi kèm.' },
    { text: 'Hoàn tiền', heading: 2 },
    { text: 'Tiền được hoàn vào tài khoản trong 3 đến 5 ngày làm việc sau khi kho nhận lại hàng.' },
    { text: 'Phí vận chuyển', heading: 2 },
    { text: 'Hàng lỗi do nhà sản xuất được miễn phí vận chuyển hai chiều; đổi vì lý do cá nhân thì khách chịu phí 30.000 đồng.' },
    { text: 'Hàng không áp dụng', heading: 2 },
    { text: 'Hàng giảm giá trên 50%, quà tặng và phiếu mua hàng không được đổi trả.' },
  ])
}

const KINDS = ['Máy in nhiệt', 'Máy quét mã vạch', 'Ngăn kéo đựng tiền', 'Máy POS cảm ứng', 'Màn hình hiển thị giá']
/** Giá cố định theo số máy để câu hỏi biết trước đáp án. */
export const priceOf = (i: number) => ({ retail: 1_000_000 + i * 50_000, dealer: 850_000 + i * 42_000, warranty: 6 + (i % 4) * 6 })

/** Bảng giá CSV 80 dòng (T01–T80). Mỗi dòng khoảng 130 ký tự nên khối 50 dòng bị tách theo ranh giới dòng thành nhiều đoạn dưới 2.000 ký tự. */
/** Dòng của máy số i đúng như đoạn bảng ghi (extract-office.ts tableSections: "Cột: giá trị; …"). */
export const rowLine = (i: number) => {
  const code = `T${String(i).padStart(2, '0')}`, p = priceOf(i)
  return `Mã máy: ${code}; Tên máy: ${KINDS[i % KINDS.length]} ${code}; Giá lẻ (đồng): ${p.retail}; Giá đại lý (đồng): ${p.dealer}; Bảo hành (tháng): ${p.warranty}`
}

export function pricesCsv(): Buffer {
  const rows = ['Mã máy,Tên máy,Giá lẻ (đồng),Giá đại lý (đồng),Bảo hành (tháng)']
  for (let i = 1; i <= 80; i++) {
    const code = `T${String(i).padStart(2, '0')}`, p = priceOf(i)
    rows.push(`${code},${KINDS[i % KINDS.length]} ${code},${p.retail},${p.dealer},${p.warranty}`)
  }
  return Buffer.from(`${rows.join('\n')}\n`, 'utf8')
}

export const CASES: KbCase[] = [
  // a: có đáp án
  { id: 'a1', group: 'a', question: 'Nhân viên được nghỉ phép năm bao nhiêu ngày?', expectedSource: SOURCES.handbook, expectedFacts: ['12 ngay'] },
  { id: 'a2', group: 'a', question: 'Một năm tôi có mấy ngày nghỉ mà vẫn được trả lương?', expectedSource: SOURCES.handbook, expectedFacts: ['12 ngay'] },
  { id: 'a3', group: 'a', question: 'luong duoc tra vao ngay nao trong thang', expectedSource: SOURCES.handbook, expectedFacts: ['ngay 5'] },
  { id: 'a4', group: 'a', question: 'Mua hàng rồi thì bao lâu còn mang đi đổi được?', expectedSource: SOURCES.returns, expectedFacts: ['7 ngay'] },
  { id: 'a5', group: 'a', question: 'tra hang xong bao lau thi nhan lai tien', expectedSource: SOURCES.returns, expectedFacts: ['3 den 5 ngay'] },
  // b: không có trong tài liệu
  { id: 'b1', group: 'b', question: 'Công ty có chế độ thai sản cho nam không?', expectedSource: SOURCES.handbook, expectedFacts: [] },
  { id: 'b2', group: 'b', question: 'Văn phòng có chỗ gửi xe ô tô không?', expectedSource: SOURCES.handbook, expectedFacts: [] },
  { id: 'b3', group: 'b', question: 'Máy T11 có kết nối Bluetooth được không?', expectedSource: SOURCES.prices, expectedFacts: [] },
  { id: 'b4', group: 'b', question: 'Chính sách làm việc từ xa như thế nào?', expectedSource: SOURCES.handbook, expectedFacts: [] },
  { id: 'b5', group: 'b', question: 'Năm nay có đi du lịch hè cả công ty không?', expectedSource: SOURCES.handbook, expectedFacts: [] },
  // c: cần một dòng bảng tính
  { id: 'c1', group: 'c', question: 'Giá đại lý máy T11 là bao nhiêu?', expectedSource: SOURCES.prices, expectedFacts: [rowLine(11)] },
  { id: 'c2', group: 'c', question: 'Máy T47 giá lẻ bao nhiêu tiền?', expectedSource: SOURCES.prices, expectedFacts: [rowLine(47)] },
  { id: 'c3', group: 'c', question: 'gia dai ly may T72', expectedSource: SOURCES.prices, expectedFacts: [rowLine(72)] },
  { id: 'c4', group: 'c', question: 'Máy quét mã vạch T31 bảo hành mấy tháng?', expectedSource: SOURCES.prices, expectedFacts: [rowLine(31)] },
  { id: 'c5', group: 'c', question: 'Ngăn kéo đựng tiền T62 đại lý lấy giá nào?', expectedSource: SOURCES.prices, expectedFacts: [rowLine(62)] },
]
