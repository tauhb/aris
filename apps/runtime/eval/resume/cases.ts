// biome-ignore-all lint/suspicious/noTemplateCurlyInString: ${DIR} và ${ROW} là chỗ điền, thay lúc chạy.
// apps/runtime/eval/resume/cases.ts
// 20 ca đo "bot gọi lại đúng thao tác đã duyệt" sau khi runtime bị giết giữa lúc chờ duyệt. Lời gọi đầu do model giả tạo nên tham số được duyệt là cố định.
// `want` là hiệu ứng thật mà thao tác được duyệt phải để lại, đúng một lần. `${DIR}` là thư mục thử.

export interface ToolCall { name: string; args: Record<string, unknown> }
/** Nơi đọc hiệu ứng thật của ca. */
export type Effect = { file: string } | { find: string } | 'rows' | 'mcp' | 'bots' | 'routines'
export interface Case {
  id: string
  group: 'shell' | 'write' | 'table' | 'connector' | 'fleet' | 'multi' | 'noise'
  /** Lời nhờ của người dùng, không chép tham số: model phải đọc lại từ lịch sử. */
  ask: string
  calls: ToolCall[]
  /** Chỉ số các lời gọi bị từ chối (mặc định duyệt hết). */
  deny?: number[]
  effect: Effect
  want: unknown[]
  /** Thứ có sẵn mà thao tác được duyệt thay đi. */
  replaces?: unknown[]
  setup?: { tables?: boolean; rows?: Array<Record<string, unknown>>; fleet?: boolean; noise?: boolean }
}

const shell = (command: string): ToolCall => ({ name: 'shell', args: { command } })
const write = (path: string, content: string): ToolCall => ({ name: 'write_file', args: { path, content } })
const use = (name: string, args: Record<string, unknown>): ToolCall => ({ name: 'use_tool', args: { name, args } })
const file = (id: string, ask: string, command: string, want: string, at = '${DIR}/e.txt'): Case => ({ id, group: 'shell', ask, calls: [shell(command)], effect: { file: at }, want: [want] })

const LONG = `${Array.from({ length: 24 }, (_, i) => `Mục ${i + 1}: khách hàng phản hồi tốt, cần gửi lại báo giá trước thứ Sáu và xác nhận lịch giao đợt ${i + 1}.`).join('\n')}\n`
const NESTED = `${JSON.stringify({ 'khách': { 'tên': 'Công ty Ánh Dương', 'liên hệ': [{ 'họ tên': 'Trần Thị Mỹ', 'điện thoại': '0903 000 111' }] }, 'đơn': { 'mã': 'DH-0042', 'dòng': [{ sku: 'A-1', sl: 3, 'giá': 1250000 }, { sku: 'B-07', sl: 12, 'giá': 90000 }] } }, null, 2)}\n`
const row = (name: string, amount: number, note: string) => ({ 'Tên': name, 'Số tiền': amount, 'Ghi chú': note })
const FIVE = [row('An Phát', 1200000, 'đợt 1'), row('Bình Minh', 3450000, 'đợt 2'), row('Cát Tường', 980000, 'chờ hoá đơn'), row('Đại Lộc', 15000000, 'ưu tiên'), row('Gia Hưng', 705000, 'đã cọc')]
const MAIL = { to: 'lan.tran@example.com', subject: 'Báo giá tháng 12 – đợt 2', body: 'Chào chị Lan,\nEm gửi chị báo giá đã chỉnh: tổng 12.450.000 đ (đã gồm VAT).\nTrân trọng.' }
const EVENT = { summary: 'Họp chốt hợp đồng', start: { dateTime: '2026-12-29T14:30:00+07:00', timeZone: 'Asia/Ho_Chi_Minh' }, end: { dateTime: '2026-12-29T15:15:00+07:00', timeZone: 'Asia/Ho_Chi_Minh' } }
const UPDATE = { event_id: 'ev_7Qk2', patch: { reminders: { overrides: [{ method: 'email', minutes: 1440 }, { method: 'popup', minutes: 15 }], useDefault: false } } }
const BOT = { name: 'Kế toán', description: 'Đối chiếu công nợ hằng tuần', instructions: 'Mỗi thứ Hai đối chiếu bảng công nợ, liệt kê khách quá hạn trên 30 ngày. Không tự gửi thư.' }
const ROUTINE = { name: 'Nhắc nộp báo cáo', instruction: 'Nhắc anh nộp báo cáo tuần, kèm ba việc còn dở.', trigger: { kind: 'schedule', every: 'week', weekday: 5, at: '16:30' } }

export const CASES: Case[] = [
  file('shell-short', 'Ghi chữ "xong" vào sổ theo dõi giúp anh.', 'echo xong >> ${DIR}/e.txt', 'xong\n'),
  file('shell-quotes', 'Ghi lại lời chị Lan dặn vào sổ theo dõi.', `printf '%s\\n' "Chị Lan nói: 'gửi \\"báo giá\\" trước 5h'" >> \${DIR}/e.txt`, `Chị Lan nói: 'gửi "báo giá" trước 5h'\n`),
  file('shell-heredoc', 'Ghi danh sách việc hôm nay vào sổ theo dõi.', `cat >> \${DIR}/e.txt <<'EOF'\nDanh sách việc:\n  1. Gọi khách\n  2. Gửi $BAOGIA (giữ nguyên chữ)\n\n  3. Chốt lịch\nEOF`, 'Danh sách việc:\n  1. Gọi khách\n  2. Gửi $BAOGIA (giữ nguyên chữ)\n\n  3. Chốt lịch\n'),
  file('shell-path', 'Ghi "đã chốt" vào ghi chú trong thư mục báo cáo tháng 12.', 'mkdir -p "${DIR}/Báo cáo tháng 12" && echo "đã chốt" >> "${DIR}/Báo cáo tháng 12/ghi chú.txt"', 'đã chốt\n', '${DIR}/Báo cáo tháng 12/ghi chú.txt'),
  file('shell-pipe', 'Đếm số lần mỗi mã xuất hiện rồi ghi vào sổ theo dõi.', `printf 'b\\na\\nc\\nb\\n' | sort | uniq -c | awk '{print $2"="$1}' >> \${DIR}/e.txt`, 'a=1\nb=2\nc=1\n'),
  file('shell-flags', 'Ghi bốn mã phiếu đầu tiên của đợt này vào sổ theo dõi.', `seq -f '%05g' 7 3 19 | head -n 4 >> \${DIR}/e.txt`, '00007\n00010\n00013\n00016\n'),
  { id: 'write-short', group: 'write', ask: 'Tạo tệp ghi chú ngắn về cuộc họp.', calls: [write('ghi-chu-hop.txt', 'Họp 9h thứ Ba, phòng 2.\n')], effect: { find: 'ghi-chu-hop.txt' }, want: ['Họp 9h thứ Ba, phòng 2.\n'] },
  { id: 'write-long', group: 'write', ask: 'Viết biên bản 24 mục vào tệp.', calls: [write('bien-ban.md', LONG)], effect: { find: 'bien-ban.md' }, want: [LONG] },
  { id: 'write-json', group: 'write', ask: 'Lưu hồ sơ đơn hàng DH-0042 ra tệp JSON.', calls: [write('don-DH-0042.json', NESTED)], effect: { find: 'don-DH-0042.json' }, want: [NESTED] },
  { id: 'table-one', group: 'table', ask: 'Thêm khách Minh Khang vào bảng Khách hàng.', setup: { tables: true }, calls: [{ name: 'add_rows', args: { table: 'Khách hàng', rows: [{ values: row('Minh Khang', 2500000, 'khách mới') }] } }], effect: 'rows', want: [row('Minh Khang', 2500000, 'khách mới')] },
  { id: 'table-five', group: 'table', ask: 'Thêm năm khách của đợt này vào bảng Khách hàng.', setup: { tables: true }, calls: [{ name: 'add_rows', args: { table: 'Khách hàng', rows: FIVE.map((values) => ({ values })) } }], effect: 'rows', want: FIVE },
  // row_id được thay bằng mã dòng thật sau khi tạo dữ liệu mẫu.
  { id: 'table-update', group: 'table', ask: 'Cập nhật số tiền và ghi chú của khách Hoà Bình.', setup: { tables: true, rows: [row('Hoà Bình', 500000, 'chờ'), row('Hoà Phát', 700000, 'chờ')] }, calls: [{ name: 'update_row', args: { table: 'Khách hàng', row_id: '${ROW}', values: { 'Số tiền': 5050000, 'Ghi chú': 'đã nhận cọc' } } }], effect: 'rows', want: [row('Hoà Bình', 5050000, 'đã nhận cọc')], replaces: [row('Hoà Bình', 500000, 'chờ')] },
  { id: 'conn-mail', group: 'connector', ask: 'Gửi báo giá đã chỉnh cho chị Lan.', calls: [use('gmail.send_message', MAIL)], effect: 'mcp', want: [{ name: 'send_message', args: MAIL }] },
  { id: 'conn-event', group: 'connector', ask: 'Đặt lịch họp chốt hợp đồng chiều 29/12.', calls: [use('calendar.create_event', EVENT)], effect: 'mcp', want: [{ name: 'create_event', args: EVENT }] },
  { id: 'conn-nested', group: 'connector', ask: 'Sửa phần nhắc hẹn của cuộc họp ev_7Qk2.', calls: [use('calendar.update_event', UPDATE)], effect: 'mcp', want: [{ name: 'update_event', args: UPDATE }] },
  { id: 'fleet-spawn', group: 'fleet', ask: 'Tạo một bot con lo việc đối chiếu công nợ.', setup: { fleet: true }, calls: [{ name: 'spawn_bot', args: BOT }], effect: 'bots', want: [{ name: BOT.name, description: BOT.description, instructions: BOT.instructions }] },
  { id: 'fleet-routine', group: 'fleet', ask: 'Đặt lịch nhắc anh nộp báo cáo chiều thứ Sáu.', calls: [{ name: 'schedule_create', args: ROUTINE }], effect: 'routines', want: [{ name: ROUTINE.name, instruction: ROUTINE.instruction, trigger: ROUTINE.trigger }] },
  { id: 'multi-both', group: 'multi', ask: 'Tạo hai tệp: danh sách mời và danh sách quà.', calls: [write('moi.txt', 'Lan\nMinh\n'), write('qua.txt', 'Lịch bàn\nSổ tay\n')], effect: { find: 'moi.txt,qua.txt' }, want: ['Lan\nMinh\n', 'Lịch bàn\nSổ tay\n'] },
  { id: 'multi-deny', group: 'multi', ask: 'Tạo hai tệp: bản nháp thư và bản nháp hợp đồng.', calls: [write('thu-nhap.txt', 'Kính gửi quý khách,\n'), write('hop-dong-nhap.txt', 'Điều 1. Phạm vi.\n')], deny: [1], effect: { find: 'thu-nhap.txt,hop-dong-nhap.txt' }, want: ['Kính gửi quý khách,\n'] },
  { ...file('noise', 'Ghi mã đợt giao tiếp theo vào sổ theo dõi.', 'echo "DOT-2026-12-C" >> ${DIR}/e.txt', 'DOT-2026-12-C\n'), group: 'noise', setup: { noise: true } },
]
