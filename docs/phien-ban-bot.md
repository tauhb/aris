# Phiên bản bot

Mục **Phiên bản** trong ngăn bot ghi lại mọi lần cấu hình bot đổi thật sự, để xem bot đã đổi gì, so hai thời điểm, quay về bản cũ, thử một thay đổi trước khi áp.

## Phiên bản ra đời khi nào

Mỗi lần lưu làm cấu hình đổi thật sự (chỉ dẫn, model, skill, kết nối, chế độ duyệt, máy, giọng…) là một bản mới, không sửa được. Lưu mà nội dung y hệt bản mới nhất thì không ra bản.

Một bản chụp gồm: hồ sơ (tên, linh vật, mô tả, chỉ dẫn), model và chuỗi dự phòng, skill được gán kèm nội dung từng skill, kết nối (chỉ mã kết nối và nhãn, **không khoá, không token**), quyền và máy (chế độ duyệt, tool tắt, bot con, tự nhớ, máy tính, giọng). Không gồm: chỗ đặt ở thanh bên, chủ bot, trạng thái lưu trữ, lịch tự động, trí nhớ, hạn mức ngân sách. Bản chụp, nội dung skill, nháp, tin nhắn và đáp án của câu thử đều mã hoá bằng khoá của space.

Nguồn của bản hiện ở dòng phụ: **Ngăn bot** (sửa ở ngăn), **Chat** (duyệt thẻ đổi cài đặt), **Hoàn tác**, **Sửa skill**, **Áp nháp**, **Quay về**, **Bản đầu** (tạo lúc khởi động cho bot có từ trước), **Đổi ngoài lịch sử**.

**Đổi ngoài lịch sử:** những thay đổi hàng loạt không đi qua đường ghi theo từng bot (xoá khoá model, thu hồi máy, lưu trữ bộ sưu tập, chuyển chủ, gỡ plugin…) không tự ghi bản. Lần tới ai mở mục Phiên bản, tạo nháp, áp nháp hoặc quay về, hệ thống so cấu hình đang chạy với bản mới nhất và ghi một bản "Đổi ngoài lịch sử" nếu có khác.

**Giữ lại:** 100 bản gần nhất mỗi bot. Bản bị cắt kéo theo nội dung skill không còn bản nào dùng và kết quả bộ thử gắn với bản đó.

## So sánh

Tích chọn hai bản rồi bấm **So sánh**, hoặc "So với bản đang dùng" ở menu `…` của một bản. Hộp so sánh có khối **Quyền và máy** (dòng làm bot có quyền rộng hơn được tô cảnh báo) rồi so từng dòng chữ; "Chỉ hiện chỗ khác" gấp phần giống nhau. Có thể tải một bản về dạng tệp `.md` theo định dạng đội (`aris.team`, NC10); tệp này **không** chứa quyền, chế độ duyệt, máy.

## Quay về

**Quay về** một bản cũ không xoá lịch sử: nó ra một bản mới có ghi "Quay về bản N". Quyền thực hiện: chủ bot hoặc quản trị space.

- **Skill dùng chung.** Quay về luôn trả lại danh sách skill được gán. Skill nào nội dung hiện tại khác bản đã chọn thì hộp hiện ô "trả nội dung về" cho từng skill, ghi tên các bot khác đang dùng skill đó; mặc định giữ nguyên nội dung hiện tại. Chỉ chủ skill mới trả được nội dung skill cá nhân, skill công ty không ghi từ đây (vào mục bỏ qua).
- **Nới quyền.** Nếu bản đích làm bot có quyền rộng hơn (chế độ duyệt Hỏi < Tự động < Không hỏi, bật lại tool đang tắt, bật bot con, thêm kết nối, đổi máy…) thì hộp hiện khối cảnh báo và nút chỉ bấm được sau khi tích "Tôi hiểu bot sẽ có quyền rộng hơn".
- **Mục bỏ qua.** Những gì không còn thì bỏ qua và liệt kê: khoá model đã xoá, skill đã lưu trữ hoặc không còn quyền thấy, kết nối đã gỡ, máy đã xoá, khoá giọng đã xoá, tên trùng bot khác (giữ tên hiện tại).
- **Bot vừa đổi.** Giữa lúc mở hộp và bấm có người khác đổi bot thì báo "Bot vừa đổi, xem lại so sánh".

## Nháp và chạy thử

Sửa thẳng ở ngăn vẫn có hiệu lực ngay. Muốn thử trước thì bấm **Sửa thử trong nháp** (mỗi bot một nháp): ngăn chuyển sang chế độ "Đang sửa nháp, bot vẫn chạy bản N", mọi ô lưu tự động, và khung **Chạy thử** thay vùng chat (nút ✕ để về chat thường; nháp vẫn còn, bấm **Mở nháp** để vào lại). Nháp đã dựng từ một bản cũ hơn bản đang dùng thì có dòng "Bản đang dùng đã đổi từ khi tạo nháp".

Chat thử trả lời bằng cấu hình nháp trên một luồng thử riêng (không hiện ở danh sách hội thoại, tìm kiếm, hoạt động; không gửi ra kênh). An toàn:
- **Đọc trí nhớ và Kho kiến thức như thật, không ghi gì:** tool ghi trí nhớ bị từ chối, tự nhớ và dọn trí nhớ không chạy.
- **Ép duyệt:** chế độ duyệt luôn là Hỏi bất kể nháp; tool có tác động ra ngoài hiện thẻ duyệt.
- **Không giao việc:** bot con, `message_bot`, giao việc cho bot khác và gửi tin ra kênh đều bị từ chối.
- Phiên thử dùng máy của bot thật, không dùng máy chọn trong nháp.
- Chi phí lượt thử tính vào ngân sách như lượt thường, tách được bằng nguồn `test`.

**Xoá cuộc thử** đặt lại luồng thử. **Bỏ nháp** xoá nháp, luồng thử và phiên của nó. **Áp dụng…** mở hộp xem trước (thay đổi, skill dùng chung, cảnh báo quyền, mục bỏ qua, ghi chú tuỳ chọn) rồi ra bản "Áp nháp" và xoá nháp. Sửa nội dung skill trong nháp chỉ ghi vào nháp; khi áp thì ghi vào skill thật.

## Bộ câu thử

Mục **Bộ câu thử** (tab cạnh Phiên bản) là danh sách câu khách hỏi kèm tiêu chí để kiểm bot tự động.

- **Giới hạn:** 30 câu mỗi bot; tin nhắn ≤ 4.000 ký tự; "Câu trả lời phải có" và "Không được có" tối đa 10 cụm mỗi loại, mỗi cụm ≤ 200 ký tự (không phân biệt hoa thường); tiêu chí chấm ≤ 1.000 ký tự. Phải có ít nhất một trong ba loại.
- **Tiêu chí chấm** do **Model phụ** của công ty chấm đạt hoặc trượt. Công ty chưa đặt Model phụ thì câu đó hiện "Chưa chấm được" (không tính đạt hay trượt).
- **Tự chạy khi áp.** Mở hộp **Áp dụng** hoặc **Quay về** thì bộ thử chạy ngay với ứng viên và với bản đang dùng, hiện tiến độ và bảng "Câu · Bản N · Nháp" với nhãn Đạt, Trượt, "Trượt · tụt" (bản đang dùng đạt mà bản mới trượt). Có thể bấm **Chạy bộ thử** trong khung chạy thử hoặc **Chạy với bản đang dùng** ở tab Bộ câu thử.
- **Chi phí.** Chạy bằng model thật, tính vào ngân sách; mỗi câu chạy hai phía nên tốn gấp đôi. Tối đa 2 phiên cùng lúc, mỗi câu tối đa 3 phút (quá thì trượt "Quá thời gian"), mỗi bot một lần chạy một lúc (chạy lại thì dừng lần cũ). Ngân sách cạn thì lần chạy dừng, kết quả đã có vẫn giữ. Trong bộ thử, mọi tool cần duyệt bị tự từ chối.
- **Không chặn.** Kết quả chỉ để tham khảo, không ngăn áp dụng; kết quả được lưu cùng bản mới ("Bộ thử 3/4 đạt · bản trước 4/4").

## Nháp từ Cải thiện bot

Nháp có nguồn `proposal` còn do **Cải thiện bot** (NC20, `docs/cai-thien-bot.md`) tạo từ các thay đổi người đã chọn, ghi chú "Cải thiện bot lần N". Mỗi bot vẫn một nháp: nháp tay chưa áp thì Cải thiện bot không tạo nháp mới (hộp báo "Bot đang có nháp tay. Mở nháp để áp hoặc bỏ trước khi chạy thử đề xuất."; bỏ nháp tay phải xác nhận); nháp `proposal` cũ bị thay. Áp nháp này ở hộp **Áp dụng** thì phiên cải thiện của bot chuyển "đã áp" (dòng "Đã áp phiên bản N"), và mốc nhãn "Cần xem" của bot được đẩy theo phiên bản mới. Nháp `proposal` **không áp được** khi bot đã đổi từ lúc phân tích hoặc phiên cải thiện không còn mở (đã cũ, đã bỏ): áp trả BAD_REQUEST `BAD_STATE` "Bot đã đổi từ khi phân tích. Phân tích lại để có đề xuất mới." và nháp còn nguyên; nháp tay không bị ảnh hưởng. Hộp Áp dụng mở từ phiên cải thiện dùng lại lần chạy thử đã có thay vì chạy lại; nếu người dùng sửa nháp sau khi chạy thử thì kết quả là của nháp trước khi sửa (có ghi chú trên hộp). Câu thử `source='feedback'` đến từ đánh giá 👎 (tab Đánh giá).

## Quay về từ chat

Người nói "quay lại bản trước" thì bot gọi `list_bot_versions` (số bản, ai, nguồn, ghi chú, tóm tắt thay đổi; không trả nội dung chỉ dẫn hay skill) rồi `propose_bot_restore`, đăng thẻ **Quay về** trong chat. Duyệt trên thẻ là quay về không trả nội dung skill và không chấp nhận nới quyền; bản đích mà nới quyền thì thẻ chỉ có liên kết mở ngăn bot để xem và xác nhận. **Bot không tự quay về, không tự áp nháp**, chỉ đề xuất. Chỉ chủ bot hoặc quản trị space duyệt được.

## Quyền

Sửa phiên bản, nháp, câu thử, quay về, áp nháp: chủ bot hoặc quản trị space. Ai xem được bot thì xem được danh sách bản, so sánh, câu thử và kết quả.

## Giới hạn còn mở

- Những thay đổi hàng loạt ra bản "Đổi ngoài lịch sử" muộn (lần tới có người mở), không ghi đúng lúc và đúng người.
- Dạy việc (`teach`) bằng chat và `save_skill` ghi phiên bản nhưng chưa có test hành vi riêng cho đường dạy việc; xoá skill (lưu trữ) và `spawn_bot` không ghi bản ngay.
- Phiên thử chưa áp máy riêng của nháp; chỉ `sharedMachine` theo loại máy.
- Kết quả bộ thử dao động giữa các lần vì dùng model thật; câu có tiêu chí chấm còn phụ thuộc Model phụ.
- Chưa có hai bản trả lời cạnh nhau, câu thử nhiều lượt, cổng chặn áp khi bộ thử trượt, phiên bản qua MCP/CLI/API công khai, ghim phiên bản skill hay môi trường dev/staging/prod.
