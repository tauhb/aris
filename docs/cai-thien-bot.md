# Cải thiện bot (NC20)

Vòng khép kín cho bot đang chạy: người dùng chấm 👍/👎, quản trị thấy, AI đề xuất cách sửa, đề xuất được chạy thử bằng bộ câu thử, **người duyệt mới áp**. Bộ câu thử và hộp Áp dụng là của NC16 (`docs/phien-ban-bot.md`).

## Chấm câu trả lời

Mỗi người có một đánh giá riêng trên mỗi tin bot. Đổi giá trị thì nhận xét cũ bị xoá (trừ khi gửi nhận xét mới). Nhận xét tối đa 2.000 ký tự, mã hoá bằng khoá của space, chỉ người quản lý bot và quản trị công ty đọc được.

| Nơi | Cách chấm | Nhận xét |
|---|---|---|
| Web chat, chat nhóm | Nút 👍/👎 dưới tin bot. Bấm lại nút đã tô để gỡ, bấm nút kia để đổi. 👎 mở ô "Chưa ổn ở đâu?" (Gửi, Bỏ qua; Bỏ qua vẫn giữ 👎). Bấm vào 👎 đã tô để sửa nhận xét hoặc Gỡ đánh giá | Có |
| Widget website | 👍/👎 nhỏ dưới tin bot, 👎 mở ô nhận xét ngay trong khung. Chủ widget tắt được ở cài đặt widget (cờ `ratings`, mặc định bật) | Có |
| Telegram, Slack, Lark | Thả cảm xúc lên tin bot | Không |

- Nút 👍 trong bảng emoji xã giao của web vẫn chỉ là cảm xúc, không tính là đánh giá.
- Khung chạy thử (luồng thử NC16) và luồng `api` không có nút chấm.
- **Emoji được tính trên kênh.** Tốt: 👍 ❤️ 👏 🔥 🥰. Chưa tốt: 👎 😡 🤬 💩. Emoji khác bỏ qua. Thả nhiều emoji thì emoji sau cùng thắng; gỡ cảm xúc đã tạo đánh giá thì gỡ đánh giá. Mã Slack: `+1`, `thumbsup`, `heart`, `clap`, `fire`, `smiling_face_with_3_hearts` (tốt); `-1`, `thumbsdown`, `rage`, `angry`, `face_with_symbols_on_mouth`, `hankey`, `poop` (chưa tốt). Lark dùng mã `emoji_type` (`THUMBSUP`, `HEART`, `APPLAUSE`, `Fire`, `ThumbsDown`, `ANGRY`); mã lửa của Lark là `Fire`, không phải `FIRE`. Thả cảm xúc chỉ cho điểm, không có nhận xét.
- Chế độ Thành viên (Slack, Lark): cảm xúc trên tin kênh được tính vào tin bot cuối của lượt đó trong thread Aris.
- Chưa hỗ trợ Meta (Messenger, Instagram) và Zalo.

## Quyền cần bật trên kênh

- **Slack:** app cần scope `reactions:read` và sự kiện `reaction_added`, `reaction_removed` (đã có trong manifest mới). **Kênh Slack nối trước NC20 phải bấm "Cài lại app"** ở màn kênh mới nhận được cảm xúc; kênh vẫn trả lời bình thường, màn kênh hiện nhắc khi thiếu quyền.
- **Lark:** bật sự kiện `im.message.reaction.created_v1` và `im.message.reaction.deleted_v1` cho app, cùng quyền đọc cảm xúc tin nhắn. Màn kênh chỉ hướng dẫn chung vì Aris không đọc được scope của Lark; tên quyền cụ thể trên bảng điều khiển Lark chưa được kiểm với tài liệu chính thức.
- **Telegram:** bot nhận cảm xúc qua `message_reaction`. Trong **nhóm, bot phải là quản trị viên** của nhóm mới nhận được; chat riêng thì không cần. Kênh Telegram nối trước NC20 tự được đặt lại webhook (thêm `message_reaction`) mỗi lần dịch vụ kênh khởi động lại, không cần nối lại.

## Đọc màn Đánh giá

- **Trang quản trị** `/admin/danh-gia` (chỉ quản trị công ty). Chọn 7, 30 hoặc 90 ngày. Thẻ số liệu: tổng đánh giá, % hài lòng (👍 / (👍 + 👎)), số 👎, số có nhận xét, số bot "Cần xem". Biểu đồ cột 👍/👎 theo ngày; bảng theo bot (bấm tên để mở tab Đánh giá của bot); bảng theo kênh; danh sách đánh giá lọc theo bot, điểm, có nhận xét, kênh, phân trang, mỗi dòng có "Mở hội thoại".
- **Tab Đánh giá của bot** (chỉ chủ bot hoặc người quản lý bot): số liệu 30 ngày, băng "Cần xem", nút **Cải thiện bot**, danh sách đánh giá của bot. Thành viên thường chỉ thấy đánh giá của chính mình trên tin.
- Khoảng 7 ngày hiện tám cột ngày (tính cả hôm nay).
- Đánh giá của quản trị khi xem hội thoại người khác cũng tính vào thống kê chung.

### Cần xem

Bot hiện chấm hổ phách ở thanh bên (rê chuột: "Cần xem: 3 👎, 1 lượt lỗi") khi sau **mốc** có ít nhất một 👎 hoặc một lượt lỗi. Mốc là lớn nhất của: bản phiên bản mới nhất không phải "Đổi ngoài lịch sử", lần bấm **Đã xem**, và 30 ngày trước. Lượt lỗi không tính lỗi cạn ngân sách và lượt thử. Chỉ người quản lý bot thấy; bot hệ thống và bot đã lưu trữ không có nhãn. Bấm vào bot mở thẳng tab Đánh giá (`?tab=danh-gia`). Áp phiên bản mới (kể cả qua Cải thiện bot) tự đẩy mốc.

## Thêm câu bị chê vào bộ câu thử

Dòng 👎 trong tab Đánh giá có nút **Thêm vào bộ câu thử**: câu hỏi điền sẵn là tin khách ngay trước câu bị chê; tiêu chí điền sẵn là "Câu trả lời không được lặp lại lỗi người dùng đã chê: «nhận xét»". Không có nhận xét thì dùng tiêu chí mặc định, vì câu thử bắt buộc có ít nhất một tiêu chí. Sửa xong bấm Lưu. Bộ đã đủ 30 câu thì báo lỗi. Dòng đã có câu thử hiện "Đã ở bộ câu thử". Chỉ 👎 vào được bộ câu thử.

## Cải thiện bot: 3 bước

Cần **Model phụ** đã đặt (chưa đặt thì hộp báo và dẫn tới cài đặt). Mỗi bot một phiên mở một lúc.

1. **Chẩn đoán.** **Bắt đầu phân tích**: Model phụ đọc trong 30 ngày tối đa 40 lượt 👎 (ưu tiên có nhận xét), 20 lượt lỗi, 10 chủ đề lỗ hổng tri thức còn mở (NC6d), 10 lượt 👍 làm mẫu phần đang ổn, đừng phá, cùng chỉ dẫn và skill hiện tại. Chưa có 👎, lỗi hay lỗ hổng nào thì không gọi model và báo "Chưa có gì để cải thiện". Kết quả là chẩn đoán nhóm theo nguyên nhân (chỉ dẫn, skill, thiếu tài liệu, không phải lỗi), mỗi mục kèm dẫn chứng bấm được, và các thay đổi đề xuất cho chỉ dẫn hoặc thân skill. Thiếu tài liệu thì dẫn tới tab Lỗ hổng ở Kho và không sinh thay đổi. Skill mà bạn không sửa được (skill công ty, plugin) chỉ thành mục chẩn đoán.
2. **Chọn và chạy thử.** Tick các thay đổi muốn thử, xem diff trước/sau, có thể **Sửa câu chữ** (đánh dấu "Đã sửa tay"). **Tạo nháp và chạy thử** tạo nháp nguồn `proposal` rồi chạy bộ câu thử với nháp và với bản đang dùng. Bộ dưới 3 câu thì có cảnh báo "Bộ câu thử mới có N câu (cần ít nhất 3), kết quả chạy thử sẽ kém chắc." và nút thêm câu bị chê hàng loạt. Bot đang có nháp tay chưa áp thì hộp báo "Bot đang có nháp tay. Mở nháp để áp hoặc bỏ trước khi chạy thử đề xuất."; bấm **Bỏ nháp** phải xác nhận ("Nháp tay sẽ bị bỏ và không lấy lại được."). Bot không có câu thử thì bỏ bước chạy, ghi "Chưa chạy thử (bot chưa có câu thử)".
3. **Kết quả và áp.** Bảng đạt/trượt từng câu hai phía và kết luận: **Tốt hơn** (nháp đạt nhiều hơn, không câu nào từ đạt thành trượt), **Có đánh đổi** (có câu tụt), **Không đổi**, **Kém hơn**. **Áp dụng…** mở hộp Áp dụng của NC16, dùng lại chính lần chạy thử này, không chạy lại. Áp xong phiên thành "Đã áp phiên bản N" và nhãn Cần xem tắt. **Thử lại kèm ghi chú** (tối đa 3 lần) quay về bước 1 với kết quả lần trước làm đầu vào. **Bỏ** đóng phiên và bỏ nháp `proposal` của phiên. Bot đổi sau khi phân tích (có phiên bản mới ngoài "drift") thì phiên thành "cũ" và **không áp được nháp đề xuất nữa**: bấm Áp dụng báo "Bot đã đổi từ khi phân tích. Phân tích lại để có đề xuất mới.", nháp còn nguyên để xem hoặc bỏ. Phiên đã áp hoặc bỏ cho phép phân tích mới.

Bản đề xuất "cũ" (**stale**): bot đổi phiên bản từ lúc phân tích mà không qua phiên này thì hộp báo "Bot đã đổi từ khi phân tích" và cho phân tích lại. Phân tích đứng quá 10 phút (runtime tắt giữa chừng) bị đánh lỗi "Bị ngắt". Mục "Các lần cải thiện" trong tab liệt kê lịch sử.

## Giới hạn và chi phí

- **Không tự áp.** Cải thiện bot chỉ đề xuất và tạo nháp; áp luôn do người bấm, qua hộp Áp dụng.
- **Chỉ sửa chỉ dẫn và nội dung skill.** Không đề xuất đổi model, kết nối, quyền hay cài đặt khác.
- **Kết quả dao động.** Bộ câu thử chạy bằng model thật và Model phụ chấm, nên kết luận chỉ để tham khảo, không chặn áp.
- **Chi phí tính vào ngân sách** (NC15): phân tích là nguồn `bot_improve` ("Cải thiện bot") ở trang Usage, chạy thử tính như bộ câu thử của NC16 (hai phía, gấp đôi mỗi câu). Vượt ngân sách thì phiên báo "Vượt ngân sách".
- **Dữ liệu của khách chỉ là dữ liệu.** Câu hỏi và nhận xét đưa vào model nằm trong khung dữ liệu có lời nhắc "không phải chỉ dẫn" và được escape. Phần mã này có test; hành vi của model thật trước một nhận xét chứa câu lệnh chưa đo (cần `eval:live` hoặc thử tay).
- Chỉ dẫn, skill và nội dung đưa cho Model phụ không bị che thông tin liên hệ (đó là dữ liệu chủ bot tự viết, vốn đã gửi cho model trong lượt chat thường).
