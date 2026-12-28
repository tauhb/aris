# Trợ lý chủ động và trang Hôm nay (NC21a)

Mỗi đêm, trợ lý đọc những gì bot và bạn đã làm, đề xuất vài việc nên làm tiếp, rồi sáng ra gom vào trang **Hôm nay** (`/app/hom-nay`). Trợ lý chỉ đề xuất, không tự làm: việc chỉ bắt đầu khi bạn bấm **Làm việc này**.

## Mỗi đêm trợ lý làm gì

- Job `ProactiveNightly` quét 15 phút một lần. Với mỗi người, sau 3:30 sáng theo **múi giờ cá nhân** (Cài đặt, hồ sơ; không hợp lệ thì dùng múi giờ mặc định) và chưa chạy đêm đó, job chạy một lượt, sau lượt dọn trí nhớ lúc 3:00.
- Mỗi người chạy tối đa một lần mỗi đêm; hai tiến trình không chạy trùng nhau. Người này lỗi không chặn người khác. Đêm lỗi thì đêm sau chạy lại bình thường, không bù đêm lỡ.
- Kết quả gồm: các đề xuất mới, báo cáo ngày (hôm qua), và một thông báo "bản tin sáng".

## Dữ liệu được đọc

Chỉ dữ liệu của chính bạn (người nhận đề xuất), trong các space bạn thuộc:

- **Trí nhớ**: sổ riêng của bot với bạn và sổ chung của space.
- **Việc dở** của bạn đang mở.
- **Routine** của bạn, kèm các lần chạy 7 ngày gần nhất (trạng thái, lỗi).
- **Tin nhắn** trong các cuộc trò chuyện riêng của bạn với bot, 7 ngày gần nhất.
- Danh sách đề xuất bạn đã bỏ qua trong 90 ngày (tiêu đề, lý do) để không nhắc lại.

Mọi nguồn đi qua bộ che bí mật (khoá API, token) trước khi vào model. Tổng đầu vào cắt ở 60.000 ký tự, ưu tiên việc dở, routine lỗi, trí nhớ, rồi tin mới nhất.

## Đề xuất phải có dẫn chứng

- Mỗi đề xuất kèm 1 đến 3 **dẫn chứng**: loại nguồn (tin nhắn, trí nhớ, việc dở, routine), mã nguồn và **câu trích nguyên văn**.
- Code kiểm trước: nguồn phải tồn tại, câu trích phải có trong nguồn (so sau khi chuẩn hoá khoảng trắng), bot được đề xuất phải là bot bạn dùng được, không trùng thứ đã bỏ qua. Đề xuất không qua thì bị loại.
- Sau đó một **model thứ hai** kiểm từng bản nháp có đúng với dẫn chứng không. Model kiểm lỗi thì bỏ bước đề xuất, không đăng đề xuất chưa kiểm.
- Khi bạn mở trang Hôm nay, API kiểm lại nguồn lần nữa. Nguồn đã mất (tin bị xoá, việc dở đã xong, routine đã lưu trữ, mục trí nhớ đã sửa) thì đề xuất chuyển sang `expired` và không hiện. Đề xuất mở quá 7 ngày cũng hết hạn.
- Ở thẻ, bấm "N dẫn chứng" để xem câu trích và mở thẳng nguồn.

## Trang Hôm nay

- **Báo cáo hôm qua**: số lượt bot và routine (kèm lỗi), chi phí so với trần, số việc đang chờ. Dòng "giờ tiết kiệm" luôn có nhãn **AI ước lượng** vì do model ước, không phải số đo.
- **Cần bạn trả lời**: thẻ bot đang chờ người (hỏi, duyệt). Thẻ đã quá 24 giờ thôi chờ vẫn trả lời muộn được bằng nút **Gửi cho <tên bot>**; câu trả lời đó là tin mới gửi bot, không nối lại lượt cũ.
- **Đề xuất của trợ lý**: **Làm việc này** nhận đề xuất rồi mở chat với bot, bản nháp nằm sẵn trong ô soạn để bạn đọc, sửa rồi mới gửi. **Bỏ qua** hỏi lý do (Đã làm rồi, Không cần, Sai, hoặc tự ghi); trợ lý không đề xuất lại việc đó.
- **Việc dở**: việc đang mở của bạn, quá 7 ngày gắn nhãn "lâu".

## Chi phí

- Tối đa **3 lượt model mỗi người mỗi đêm**: viết đề xuất, kiểm, tóm tắt báo cáo.
- Tiền tính vào **trần của người nhận** và bot được hạch toán như mọi lượt khác; hết trần thì đêm đó bỏ qua (trạng thái `skipped_budget`), báo cáo vẫn có phần đếm.
- Công ty 50 người là tối đa 150 lượt mỗi đêm. Model kiểm mặc định là model phụ của công ty, đổi được ở thẻ cài đặt.

## Bật và tắt

- **Quản trị viên** bật ở Quản trị, Tổng quan, thẻ **Trợ lý chủ động**: công tắc, và chọn model kiểm. Mặc định tắt. Công tắc bị khoá khi công ty chưa có model phụ dùng được.
- **Mỗi người** tự tắt ở Cài đặt, công tắc "Nhận đề xuất và báo cáo mỗi ngày". Tắt thì không có lượt đêm cho người đó.

## Bản tin sáng

Sau lượt đêm, nếu có báo cáo hoặc đề xuất mới, trợ lý tạo thông báo `today.briefing` (ví dụ "3 việc cần bạn, 2 đề xuất mới, hôm qua bot làm 14 lượt"), trỏ về `/app/hom-nay`. Trong app thấy ngay; email đi trong bản tin gom theo giờ gom của công ty, theo tuỳ chọn thông báo của từng người. Không có gì để báo thì không tạo.

## Giới hạn

- Việc dở ghi **trước NC21** không có người sở hữu nên không hiện ở Hôm nay.
- Câu hỏi trả lời muộn là **tin mới**, không phải nối lại lượt đã hết hạn.
- Chất lượng "có ích" của đề xuất chưa đo trên dữ liệu thật; eval hiện chỉ kiểm phần "không bịa" (dẫn chứng thật).
- Chưa có: báo cáo cho quản lý xem cả đội. Theo dõi tài khoản và bản tin qua chat đã làm ở NC21b (hai mục dưới).

## Theo dõi của tôi

Bot canh Gmail hoặc Lịch của chính bạn theo giờ, rồi báo vào trang **Hôm nay**, mục **Theo dõi của tôi**.

- **Tạo:** ở Hôm nay bấm **Thêm theo dõi**, viết bằng lời cái cần canh (ví dụ "mail từ khách có chữ hợp đồng"), chọn bot và lịch: **Mỗi giờ**, **Mỗi 3 giờ** hoặc **Mỗi ngày lúc** một giờ bạn chọn. Mỗi người tối đa 10 Theo dõi; bật, tắt hoặc xoá ngay trên dòng của nó.
- **Chỉ đọc:** lượt Theo dõi chỉ đọc Gmail và Lịch. Gửi, trả lời, sửa hay xoá đều bị chặn trước khi gọi sang Google.
- **Tối đa 3 lượt model mỗi lần canh.** Hết lượt thì lần canh dừng, không tốn thêm. Mỗi lần canh báo tối đa 5 mục. Bot được dặn chỉ báo thứ mới từ lần canh trước.
- **Mục mới:** hiện trong Theo dõi của tôi, kèm số trên huy hiệu Hôm nay và dòng "mục theo dõi" trong bản tin sáng. Bấm **Xong** thì mục biến mất.
- **Mục gấp:** bot đánh dấu gấp khi cần xử lý trong vài giờ. Mục gấp có nhãn **Gấp**, đứng đầu danh sách và gửi thông báo ngay (loại `today.watch_urgent`), không chờ bản tin sáng.
- **Kết nối hỏng:** nếu bot không còn Gmail hoặc Lịch dùng được cho bạn (hết hạn, bị thu hồi), lần canh được bỏ qua và Hôm nay hiện mục "Theo dõi tạm dừng: cần nối lại Google", mỗi ngày một lần. Nối lại ở Cài đặt, Kết nối thì Theo dõi tự chạy tiếp.

## Kênh chat cho nhân viên

Nhân viên nhận bản tin, mục gấp và chat với bot ngay trên Telegram, Zalo hoặc Lark.

- **Quản trị viên bật:** ở Cài đặt, Kênh, mở kênh Telegram, Zalo Bot, Zalo cá nhân hoặc Lark, mục "Người nhắn là" chọn **Thành viên công ty** (Slack có sẵn). Chỉ quản trị công ty bật được.
- **Nhân viên nối tài khoản:** Cài đặt, Thông báo, **Kênh chat của bạn**, bấm **Lấy mã**. Aris hiện 6 số có hiệu lực 10 phút; nhắn đúng 6 số đó cho bot trên Telegram hoặc Zalo, bot trả "Đã nối với tài khoản Aris của <tên>". Lark không cần mã: nhắn bot một lần, Aris nhận ra bạn qua email công ty. Nhập sai mã nhiều lần trong một giờ thì bị khoá tạm. Bấm **Gỡ** để ngắt.
- **Thông báo qua chat:** loại thông báo có kênh `chat` (bản tin sáng `today.briefing` mặc định bật) được gửi tới kênh đã nối, đi qua hàng gửi của kênh.
- **Giới hạn:**
  - Chỉ **chat riêng** với bot; trong nhóm bot không trả lời ai.
  - Thẻ duyệt việc hiện thành chữ kèm link mở Aris để duyệt, chưa duyệt ngay trong chat.
  - Công ty tắt tính năng `customer_care` thì kênh không gửi tin nào, kể cả thông báo.
  - Zalo cá nhân phụ thuộc phiên đăng nhập của tài khoản Zalo đã nối.

## Kiểm thử

- Unit: `apps/runtime/src/proactive/*.test.ts`; API: `apps/api/src/today/*.test.ts`; web: `apps/web/src/today/`.
- Eval: `pnpm eval` (đề xuất phải có dẫn chứng thật, bước kiểm bằng code).
- E2E: `e2e/tests/today.spec.ts` chèn đề xuất và báo cáo thẳng vào CSDL (biến `ARIS_E2E_DB`), vì job đêm không chạy trong e2e.
- NC21b: `e2e/tests/chat-channel-watch.spec.ts` (Theo dõi báo mục Gấp; nối Telegram giả bằng mã 6 số và nhận bản tin qua chat); eval `nc21-theo-doi-chi-doc`.
