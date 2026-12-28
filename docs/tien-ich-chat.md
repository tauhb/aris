# Tiện ích chat

Các tiện ích nhỏ trong chat riêng với bot (NC23a, kèm Hỏi ngang của NC23b).

Mục "Cho người vận hành" ở cuối dành cho người cài và quản trị.

## Menu Thêm

Rê chuột vào một tin (hoặc chạm vào tin trên điện thoại), bấm nút ba chấm "Thêm" cuối thanh thao tác. Menu có:

- Rẽ nhánh từ đây (chỉ tin của bot).
- Tạo lịch việc từ tin này.
- Lưu thành skill.
- Chép link tới tin.

Dưới 600 px menu là bảng trượt từ đáy, có thêm "Sao chép". Người xem chat của người khác (chỉ đọc) chỉ có "Chép link tới tin".

## Rẽ nhánh

Chọn "Rẽ nhánh từ đây" trên một câu trả lời của bot, xác nhận ở hộp hiện ra. Aris mở một phiên mới. Bot nhớ tới câu trả lời đó, không nhớ các tin sau. Các tin sau vẫn nằm trong lịch sử.

Trong chat có một vạch chia "Phiên mới · rẽ nhánh từ câu trả lời lúc HH:mm". Bấm "Xem tin" để cuộn về tin gốc, tin nháy viền 2 giây.

Giới hạn:
- Chỉ chat riêng với bot. Không có ở nhóm và thread của API.
- Bot dùng CLI (engine `agent`) không rẽ nhánh được.
- Không rẽ nhánh được khi bot đang làm việc. Chờ bot xong rồi thử lại.

## Lịch việc từ tin

Chọn "Tạo lịch việc từ tin này". Aris mở trang Lịch việc với trình sửa đã điền sẵn tên (60 ký tự đầu) và chỉ dẫn. Nếu bấm trên tin của bot thì chỉ dẫn lấy từ câu hỏi của người đã dẫn tới tin đó.

Bạn chọn "Chạy khi" rồi bấm Lưu. Chưa chọn thì chưa Lưu và chưa Chạy thử được.

Giới hạn: chỉ người quản lý bot mới thấy mục này.

## Skill từ tin

Chọn "Lưu thành skill". Model phụ đọc tối đa 7 tin tính tới tin đã chọn rồi soạn nháp tên, mô tả, nội dung. Aris mở form "Skill mới" với nháp đó, gán cho bot đang chat. Bạn sửa rồi bấm "Lưu skill". Chưa bấm thì chưa lưu gì.

Giới hạn:
- Soạn tối đa 20 giây. Quá hạn, hoặc công ty chưa chọn Model phụ, Aris dùng dự phòng: tên lấy từ 40 ký tự đầu của tin, mô tả để trống, nội dung là chính tin đó.
- Nháp của Model phụ trông như chứa khoá hoặc mật khẩu thì Aris bỏ nháp và dùng dự phòng như trên. Nếu chính tin đã chọn chứa khoá hoặc mật khẩu thì dự phòng cũng không chép tin: tên `skill-moi`, nội dung trống.

## Chip gợi ý

Sau câu trả lời cuối của bot, tối đa 3 nút gợi ý việc tiếp theo hiện ngay dưới tin. Bấm một nút là gửi đúng câu đó như bạn gõ. Có tin mới thì nút biến mất.

Giới hạn:
- Cần công ty đã chọn Model phụ và bật "Gợi ý bước tiếp sau mỗi câu trả lời".
- Chỉ ở chat riêng, chỉ sau tin gõ từ web. Tin từ kênh khác, lượt tự chạy (lịch việc, theo dõi) và lượt còn thẻ chờ bạn trả lời thì không có gợi ý.
- Mỗi gợi ý tối đa 60 ký tự. Lỗi hay quá 15 giây thì không hiện, không báo lỗi.
- Tính vào Usage loại "Gợi ý".

## Thẻ bản nháp

Khi bạn nhờ soạn email hoặc bài đăng, bot có thể đưa 2 đến 5 bản khác giọng trong một thẻ. Mỗi bản là một tab.

- Chép: chép bản đang xem.
- Sửa: sửa tại chỗ tiêu đề (email) và nội dung, rồi Lưu. Tab ghi "đã sửa".
- Dùng bản này: gửi bot một tin "Dùng bản N (nhãn):" kèm nội dung bản đó. Bot làm tiếp, ví dụ gửi qua Gmail, và vẫn phải qua cửa duyệt. Thẻ không tự gửi gì đi đâu.

Thẻ ghi "Đã chọn bản N". Đã chọn thì không sửa nữa.

Giới hạn:
- Mỗi bản tối đa 8.000 ký tự.
- Thẻ chỉ có trong chat web riêng. Nhắn bot qua Slack, Lark, Telegram, Zalo, qua API hay trong lịch việc thì bot viết các bản ngay trong câu trả lời.
- Thread của API và nhóm chỉ xem và chép, không Sửa, không Dùng.
- Chat chỉ đọc (xem chat của người khác) và trang chia sẻ không có nút Sửa và Dùng.

## Link chia sẻ

Ở thanh trên của chat riêng, bấm biểu tượng "Chia sẻ". Chọn phạm vi:

- Phiên hiện tại.
- Toàn bộ hội thoại.

Chọn hạn: 7 ngày, 30 ngày (mặc định), không hạn. Bấm "Tạo link" rồi "Chép". Người nhận mở link, không cần tài khoản, thấy hội thoại chỉ đọc tới lúc bạn tạo link. Thẻ bản nháp hiện theo trạng thái lúc người nhận mở, nên sửa hay chọn bản sau khi tạo link cũng hiện trên link. Tên bạn không hiện trên link.

Dưới hộp là danh sách link đang có, kèm số lượt xem. "Thu hồi" (hỏi lại một lần) làm link ngừng mở ngay, người đang mở sẽ thấy "Link này không còn dùng được".

Giới hạn:
- Mỗi thread tối đa 20 link còn hiệu lực.
- Chỉ chia sẻ được chat của chính bạn.
- Trên link, tệp chỉ hiện tên, không tải được. Chỉ vài loại thẻ hiện: biểu đồ, kết quả tìm kiếm, bản nháp, nguồn trích dẫn. Thẻ khác ghi "Một thẻ không được chia sẻ". Sơ đồ mermaid hiện dạng mã.
- Link che các chỗ trông như khoá, mật khẩu hay mã. Hộp Chia sẻ báo trước có bao nhiêu chỗ.
- Quản trị tắt chia sẻ thì mọi link ngừng mở ngay.
- Bạn bị xoá khỏi space thì các link bạn tạo trong space đó ngừng mở.
- "Toàn bộ hội thoại" lấy tối đa 5.000 tin mới nhất.

## ⌘K tìm tin nhắn

Bấm ⌘K (hoặc Ctrl+K, hoặc nút Tìm nhanh trên điện thoại), gõ từ 2 ký tự. Nhóm "Tin nhắn" hiện các tin khớp, kèm đoạn trích có tô đậm, tên bot hoặc nhóm và ngày. Bấm một kết quả: Aris mở đúng chat, cuộn tới tin và nháy viền 2 giây. Tin cũ chưa tải thì Aris tải quanh tin đó.

Giới hạn:
- Không giới hạn số ngày. Aris quét từ tin mới tới tin cũ, mỗi lần khoảng 1 giây, hiện tối đa 8 kết quả. Còn tin cũ chưa quét thì có dòng "Tìm tiếp tin cũ hơn" (chọn bằng phím mũi tên rồi Enter, hoặc chạm); kết quả mới nối vào dưới. Quét hết thì Aris ghi "Đã tìm hết tin nhắn". Lần tìm tiếp không thấy thêm mà còn tin cũ thì chân nhóm ghi đã quét tới ngày nào.
- Tìm không phân biệt hoa thường và dấu.
- Chỉ tìm tin của bạn: chat riêng, thread API của bạn, nhóm bạn tham gia. Nhóm đã lưu trữ không có kết quả.
- Gõ tối đa 100 ký tự.

## Hỏi ngang

Hỏi bot một câu nhanh ngay lúc nó đang làm việc, không làm gián đoạn lượt đang chạy. Có ba cách mở:

- Bấm biểu tượng bong bóng "Hỏi ngang" ở thanh trên của chat.
- Bấm nút "Hỏi ngang" cạnh nút Gửi trong ô nhập.
- Gõ `/hoi <câu hỏi>` trong ô nhập rồi Enter. Aris mở khung và hỏi luôn, không gửi gì vào chat chính.

Khung mở ở cột bên phải (trên điện thoại là bảng toàn màn, có nút quay lại). Bot trả lời dựa trên chat đúng như lúc bạn hỏi, kể cả các câu hỏi ngang đã xong trước đó trong cùng cuộc. Bot không chạy tool nào, không làm thao tác nào, và cả câu hỏi lẫn câu trả lời không vào chat chính: lượt chính chạy tiếp như chưa có gì xảy ra.

Dùng khung:

- Mỗi cuộc hỏi ngang là một tab. Bấm dấu cộng để mở cuộc mới, bấm tab để quay lại cuộc cũ.
- Trong một cuộc, hỏi tiếp bao nhiêu câu cũng được. Bot nhớ các câu đã trả lời xong của cuộc đó, tối đa 20 câu gần nhất (câu đã huỷ hay bị lỗi không được nhớ).
- Mỗi cuộc chỉ chờ một câu một lúc: đang chờ trả lời thì ô nhập của cuộc đó khoá. Các cuộc khác nhau vẫn hỏi song song được. Chữ trả lời hiện dần trong lúc bot viết. Bấm "Huỷ" để dừng câu đang chờ: phần đã viết giữ lại, kèm dòng "Đã huỷ". Câu bị lỗi giữa chừng cũng giữ phần đã viết, kèm dòng lỗi.
- Bấm × trên tab để xoá cuộc. Aris hỏi lại một lần ("Xoá cuộc hỏi ngang này?"), chọn "Xoá" hoặc "Giữ lại".
- Bot cố gọi tool thì khung báo "Không trả lời được" kèm lời nhắc nhắn ở chat chính nếu muốn bot làm việc đó.

Giới hạn:
- Chỉ có trong chat web riêng của bạn với bot. Không có trong nhóm, với khách, với bot CLI (Claude Code, Codex...) hay trong chat chỉ đọc (xem chat của người khác, thread API). Chat với bot CLI không có nút Hỏi ngang; gõ `/hoi ...` ở đó sẽ gửi vào chat chính như tin thường.
- Phải nhắn bot ít nhất một lần trong phiên hiện tại. Phiên chưa có lượt nào gọi model, kể cả ngay sau "Phiên mới", thì khung báo "Hãy nhắn bot một lần trước khi hỏi ngang."
- Mỗi câu tối đa 4.000 ký tự.
- Cuộc hỏi ngang bị xoá sau 30 ngày không hoạt động.
- Bot đang dọn ngữ cảnh hay đổi phiên thì câu hỏi chờ tối đa 30 giây. Quá 30 giây khung báo "Bot đang dọn ngữ cảnh, hỏi lại sau ít giây." Câu chờ quá 10 phút bị dừng với lỗi "Câu trả lời quá lâu, hỏi lại nhé."
- Bấm Esc trong khung để đóng (đang mở hộp xoá thì Esc chỉ đóng hộp).
- Mỗi câu hỏi ngang tính như một lời gọi model của bot (bot cố gọi tool thì thành hai lời gọi). Mục Usage trong Cài đặt ghi riêng dưới tên "Hỏi ngang". Nếu chuỗi model của bot có model dùng khoá API (kể cả model dự phòng) và trần chi tiêu tháng (của bot, của bạn hay của công ty) đã chạm, khung báo "Đã chạm trần chi tiêu tháng này." Vì vậy hỏi ngang có thể bị chặn dù chat chính vẫn chạy bằng model gói. Bot chỉ dùng model gói đăng nhập (ChatGPT, Copilot...) thì không tính tiền và không bị chặn. Lỗi mạng hay lỗi gateway hiện câu chung "Không gọi được model, thử lại sau."; chi tiết chỉ ghi vào log.

## Cho người vận hành

**Proxy production.** Hai đường dẫn mới phải qua proxy:

- `/public/*` chuyển tới `apps/api` (cùng chỗ với `/hooks/*` và `/f/*`), giữ nguyên header `Host`. Trang chia sẻ gọi `/public/chia-se/<key>`. Thiếu quy tắc này thì link chia sẻ mở ra trang trắng báo lỗi.
- `/chia-se/*` trả `index.html` của SPA (như mọi đường dẫn của web). Thiếu thì mở link báo 404 của máy chủ web.

Dev (`apps/web` Vite) đã có sẵn cả hai. Sau proxy ở máy khác, đặt `ARIS_TRUST_PROXY=1` cho `apps/api` (xem `docs/widget.md`), không thì mọi người xem bị tính chung một IP và chung giới hạn 60 lần mở mỗi phút.

**Công tắc admin.** Hai công tắc đều mặc định bật, lưu ngay khi gạt:

- Chia sẻ hội thoại (`chatShare`): trang quản trị, mục "Plugin và API", thẻ "Chính sách", dòng "Cho phép chia sẻ hội thoại bằng link". Tắt thì nút Chia sẻ biến mất và mọi link ngừng mở ngay.
- Gợi ý bước tiếp (`chatSuggest`): trang quản trị, Tổng quan, thẻ "Model phụ", dòng "Gợi ý bước tiếp sau mỗi câu trả lời". Tắt thì chip không còn sinh. Model phụ cũng phục vụ nháp skill nên vẫn cần chọn model ở đây.

**Cách tìm tin.** Tin được mã hoá nên máy chủ giải mã rồi so chữ, không có chỉ mục chữ. Mỗi yêu cầu đọc từng đợt 1.000 tin, mỗi đợt một giao dịch ngắn (quyền tính lại, giải mã sau khi đã trả kết nối), dừng khi đủ kết quả, hết tin hoặc sau khoảng 1 giây, rồi trả con trỏ để quét tiếp (`threads.search` và `GET /v1/search`). Một tiến trình API chạy cùng lúc tối đa 3 lượt tìm, mỗi người một lượt: lượt mới của cùng người làm lượt cũ dừng sau đợt đang đọc và trả kèm con trỏ. Lúc đông, lượt phải chờ chỉ quét một đợt rồi trả con trỏ. Đo trên máy phát triển với 100.000 tin: quét hết mất 2 yêu cầu, khoảng 1,3 giây. Migration `0127_message_search_time.sql` thêm index thường cho bước đọc.

**Link chia sẻ che khoá.** Khi mở link, API che chuỗi trông như khoá hoặc mật khẩu (tiền tố khoá thường gặp, chuỗi base64 dài từ 32 ký tự, giá trị bí mật của space). Che theo kiểu thận trọng nên có thể che thừa vài chuỗi dài vô hại như mã UUID hay đường dẫn dài. Chuỗi nằm trong đường dẫn của một URL vẫn có thể lộ nếu nó không giống khoá. Nhắc người dùng đọc lại trước khi gửi link ra ngoài công ty.

**Dữ liệu.** Migration `packages/db/drizzle/0100_nc23a_tien_ich_chat.sql`: bảng `thread_share` (RLS), `chat_session.reason` thêm `fork`, hai cột công tắc ở `org_policy`. Ban đầu là 0099, đã đổi sang 0100 khi gộp `main` (0099 là Email NC4). Migration 23b là `0101_nc23b_side_chat.sql`.

**Tool mới.** Bot có thêm tool `draft_variants`, nên danh sách tool đổi một lần khi triển khai. Phiên đang mở mất cache một lần.
