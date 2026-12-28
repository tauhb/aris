# Kênh Email (chăm sóc khách)

Kênh `email` cho bot Chăm sóc khách trả lời thư gửi tới một hộp thư hỗ trợ (vd `hotro@anphat.vn`). Thư đi qua khung chung của NC4: hộp thư Hội thoại khách, người trực, chuyển người, giới hạn theo khách, hàng đợi gửi, giờ làm việc, nhắc, gom tin, công tắc `customer_care`.

**Trạng thái:** làm xong trên nhánh `claude/nc4-kenh-email-432a05`, chưa gộp `main`, chưa kiểm với hộp thư thật (xem cuối tài liệu).

## Nối kênh

Cài đặt → Kênh → Nối kênh → **Email**. Nối bằng IMAP/SMTP với **mật khẩu ứng dụng**, không dùng OAuth. Nút **Kiểm và nối** đăng nhập IMAP, tìm INBOX và thư mục Đã gửi, rồi đăng nhập SMTP (không gửi thư). Lỗi báo đúng chỗ: "IMAP: sai mật khẩu", "SMTP: sai mật khẩu", "không kết nối được máy chủ".

Mỗi địa chỉ chỉ nối được một lần. Kênh mới có `auto_reply_strangers` bật, gom tin 30 giây, giờ làm việc mặc định như kênh NC4. Tên kênh hiển thị là địa chỉ hỗ trợ.

### Google (Gmail cá nhân, Google Workspace)

1. Bật xác minh hai bước cho tài khoản.
2. Tạo mật khẩu ứng dụng: https://support.google.com/accounts/answer/185833 (16 ký tự).
3. Trong Aris chọn nhà cung cấp **Google**, điền địa chỉ và mật khẩu ứng dụng. Máy chủ tự điền: `imap.gmail.com:993` TLS, `smtp.gmail.com:465` TLS.

Với Google và Zoho, tên đăng nhập phải là chính địa chỉ email (Aris từ chối nếu khác), để chứng minh người nối đang giữ hộp thư đó.

Google Workspace: quản trị viên có thể tắt mật khẩu ứng dụng hoặc bắt buộc OAuth; khi đó không nối được (xem Giới hạn). Google tự lưu thư SMTP vào Đã gửi nên Aris không ghi thêm.

### Zoho

1. Zoho Mail → Cài đặt → bật truy cập IMAP.
2. Tạo mật khẩu ứng dụng (cần xác thực hai lớp): https://www.zoho.com/mail/help/adminconsole/two-factor-authentication.html
3. Chọn nhà cung cấp **Zoho** và đúng **vùng dữ liệu** của tài khoản (`com`, `eu`, `in`). Máy chủ: `imap.zoho.<vùng>:993`, `smtp.zoho.<vùng>:465`.

### Máy chủ khác (cPanel, mail hosting)

Chọn **Khác** rồi điền máy chủ IMAP (cổng, TLS hoặc STARTTLS), máy chủ SMTP (cổng, TLS hoặc STARTTLS). Tên đăng nhập mặc định là địa chỉ email, sửa được nếu hosting dùng tên khác. Với cPanel thường là `mail.<tên-miền>`, IMAP 993 TLS, SMTP 465 TLS. Hỏi nhà cung cấp hosting nếu không chắc.

Với nhà cung cấp không phải Google, sau khi gửi Aris `APPEND` một bản vào thư mục Đã gửi (lỗi `APPEND` chỉ ghi cảnh báo, không làm hỏng lần gửi).

### Nối lại

Đổi mật khẩu ứng dụng thì kênh sang "Mất kết nối" (lý do đăng nhập). Bấm **Nối lại**, chỉ nhập lại mật khẩu; chỉ người nối kênh làm được. Con trỏ đọc thư giữ nguyên nên thư đến trong lúc mất kết nối được đọc bù.

## Aris đọc gì, không đọc gì

- **Chỉ đọc thư đến sau lúc nối.** Lúc nối, con trỏ đặt ở UID kế tiếp của INBOX và Đã gửi; thư cũ không bị kéo vào.
- Đọc **INBOX** và thư mục **Đã gửi**. Không thư mục khác (nhãn, Spam, thùng rác).
- **Không đổi gì trên hộp thư**: đọc bằng `BODY.PEEK[]` và `EXAMINE`, không đặt cờ đã đọc, không di chuyển, không xoá.
- Giữ kết nối bằng IMAP IDLE (làm mới mỗi 25 phút); máy chủ không có IDLE thì hỏi mỗi 60 giây. Thư mục Đã gửi quét tối thiểu mỗi 60 giây, nên thư nhân viên trả lời từ webmail có thể trễ tới khoảng một phút.
- Mỗi lượt đọc tối đa 50 thư mỗi thư mục, thư cũ trước.
- Công tắc `customer_care` tắt thì đóng phiên IMAP; bật lại đọc bù từ con trỏ.
- **Thứ tự tin dùng giờ Aris nhận thư.** Header `Date` của thư chỉ được lưu trong thư gốc ("Xem thư gốc"), để lệch đồng hồ hay thư gửi chậm không làm tin nhảy chỗ.
- Một địa chỉ khách là một hội thoại. Khách mở thư tiêu đề mới vẫn vào cùng hội thoại; không tách theo luồng thư.

### Phần mới của thư

Bot chỉ thấy phần khách vừa viết: bỏ phần trích dẫn (Gmail, Outlook, Apple Mail, Yahoo, "On … wrote:", "Vào … đã viết:", "Thư gốc", khối Từ/Đã gửi/Đến/Chủ đề), bỏ chữ ký sau `-- `. Toàn bộ thân thư vẫn xem được ở "Xem thư gốc" (chữ thuần, không HTML). Ký tự `<` trong thư được thoát thành `&lt;` trước khi tới model; chữ ẩn trong HTML chỉ là dữ liệu trong khối tin khách, không phải lệnh.

### Tệp đính kèm

- Mỗi tệp tối đa **10 MB** (trần của kho tệp chung). Tệp lớn hơn **không được lưu**: tên tệp hiện trong tin kèm ghi chú, người trực mở hộp thư gốc để lấy.
- Tối đa 10 tệp mỗi thư. Từ tệp thứ 11 chỉ **liệt kê tên**.
- Ảnh chèn trong thân thư nhỏ hơn 10 KB (logo chữ ký) bị bỏ.
- Thư lớn hơn 30 MB: chỉ đọc header và phần chữ, tệp ghi tên.
- Tệp âm thanh đi qua phần nghe tin thoại của NC4.

### Thư nhân viên trả lời từ webmail

Thư ở Đã gửi không do Aris gửi, gửi tới khách (To hoặc Cc) đã có hội thoại, thành tin **"gửi từ hộp thư"** và bot nhường `yield_min` phút. Địa chỉ chưa có hội thoại thì bỏ (Aris không tạo hội thoại từ thư mình gửi đi). Thư do Aris gửi (Message-ID `…@aris.channel`) không bị tính hai lần.

## Luật lọc thư và chống vòng

**Bỏ hẳn** (không lưu, không tạo hội thoại; chỉ tiến con trỏ):
- Thư tự động: `Auto-Submitted` khác `no`, `X-Autoreply`, `X-Autorespond`, `X-Auto-Response-Suppress: All | AutoReply`, `Precedence: bulk | junk | list | auto_reply`, `multipart/report` (bounce), `mailer-daemon@`, `postmaster@`.
- Thư danh sách (`List-Id`, `List-Unsubscribe`). **`Precedence: list` cũng bị bỏ**; luật này dùng chung với workflow Gmail NC25b (`packages/contracts/src/mail-auto.ts`), nên workflow theo dõi Google Groups cũng không chạy tới khi NC25b đổi.
- Thư từ chính hộp này, từ kênh Email khác cùng công ty hay `ARIS_MAIL_FROM`; Message-ID `@aris.channel` hoặc `@aris.workflow`; header `X-Aris-Channel` (bot Aris khác).

**Lưu nhưng bot không trả lời**, hội thoại sang Cần người:
- `no_reply` "Địa chỉ không nhận trả lời": người gửi là `noreply`, `no-reply`, `donotreply`, `notifications`...
- `cc_only` "Chỉ được CC": hộp không nằm trong To (chỉ CC, BCC hay chuyển tiếp). Khai **Địa chỉ khác của hộp này** (bí danh, tối đa 10) ở chi tiết kênh thì thư gửi tới bí danh tính như gửi tới hộp.
- `mail_cap` "Trả lời thư quá nhiều": **tối đa 5 tin bot mỗi giờ mỗi hội thoại**. Chạm trần thì bot dừng và chuyển người. Đây là chốt chặn vòng với máy trả lời tự động không có header. Giới hạn theo khách của NC4 (mặc định 20 tin/giờ, 100 tin/ngày, sửa ở chi tiết kênh) vẫn áp.

Thư bot gửi có `Auto-Submitted: auto-replied` và `X-Aris-Channel: 1` nên hai bot Aris không trả lời nhau. Thư người trực gửi trong hộp thư Aris không có `Auto-Submitted`.

## Gửi thư

- Trả lời đúng luồng thư khách mới nhất: bot luôn trả về địa chỉ `From` của thư khách, kể cả khi thư có `Reply-To` khác (chống giả mạo chuyển hướng); người trực trả lời thì theo `Reply-To` (không có thì địa chỉ khách). Không CC; tiêu đề `Re: …` (chỉ một `Re:`); `In-Reply-To` và `References` (20 mã cuối). Message-ID `<ch-<id tin>@aris.channel>`.
- Nội dung `text/plain` + `text/html` (đoạn văn, danh sách, **đậm**, link; thoát mọi ký tự HTML), chữ ký của kênh (tối đa 500 ký tự, sửa ở chi tiết kênh; trống thì dùng tên kênh), rồi khối trích thư khách.
- Đi qua hàng đợi gửi chung: thử lại, "Gửi lại", "Duyệt trước khi gửi".
- Tệp gửi đi tối đa 20 MB; lớn hơn báo "Tệp quá lớn để gửi qua email (tối đa 20 MB)".

## Lỗi và cách xử

| Hiện tượng | Nguyên nhân | Cách xử |
|---|---|---|
| Kênh "Mất kết nối", lý do đăng nhập | IMAP `AUTHENTICATIONFAILED` hoặc SMTP 535/534/530: đổi mật khẩu, tắt mật khẩu ứng dụng | Tạo mật khẩu mới, bấm **Nối lại** |
| "Máy chủ yêu cầu đăng nhập bằng OAuth (chưa hỗ trợ)" | Microsoft 365, một số Workspace | Chưa nối được; dùng hộp thư khác hoặc chờ đợt OAuth |
| "Mất kết nối" không phải lý do đăng nhập | Mạng, máy chủ tắt | Aris nối lại giãn dần (5 giây → 15 phút), 4 lần hỏng thì báo; vẫn thử tiếp |
| Cảnh báo "Không tìm thấy thư mục Đã gửi" | Tên thư mục lạ | Kênh vẫn chạy nhưng bot không biết khi nhân viên trả lời từ hộp thư |
| Thư gửi lỗi `smtp:550/551/553/554` | Người nhận không có hoặc từ chối | Xem câu theo mã trong hộp thư |
| Thư gửi lỗi 5xx khác | Máy chủ từ chối hẳn thư | Không thử lại; xem câu lỗi trong hộp thư |
| Thư gửi lỗi 552 | Thư quá lớn | Gửi tệp nhỏ hơn |
| Lỗi tạm 421/450/451/452 | Máy chủ nhận bận hoặc greylisting | Thử lại giãn dần từ 5 giây tới 1 giờ, **bỏ sau khoảng 73 phút** |
| Thư không vào hộp thư Aris | Thư lưu hỏng | Thư lưu lỗi được thử lại 3 lượt rồi **bỏ qua** (con trỏ vẫn tiến, log ghi UID) |

Số lần thử lại thư lưu hỏng đếm trong bộ nhớ, mất khi khởi động lại dịch vụ kênh. Log chỉ có mã kênh, thư mục, UID, mã lỗi; không mật khẩu, nội dung, tiêu đề; địa chỉ che dạng `ha***@anphat.vn`.

## Biến môi trường

| Biến | Ý nghĩa |
|---|---|
| `ARIS_MAIL_ALLOW_PRIVATE=1` | Cho nối tới máy chủ thư ở IP nội bộ, localhost. **Chỉ cho dev và test** (máy chủ thư giả của e2e). Đừng bật ở production: mất chốt chặn SSRF khi nối. |
| `ARIS_MAIL_FROM` | Địa chỉ gửi email hệ thống (OTP); thư từ địa chỉ này bị bỏ ở kênh Email. |

Không có biến nào khác cho kênh Email; máy chủ do người nối kênh nhập, đi qua bộ chặn địa chỉ nội bộ chung.

## Giới hạn

- Không có OAuth (Gmail API, Microsoft 365). Microsoft 365 thường không dùng được vì chỉ cho OAuth.
- Chỉ INBOX và Đã gửi; không đọc nhãn, Spam hay thư mục khác.
- Không tách hội thoại theo luồng thư; không CC/BCC khi trả lời; không gửi thư mới chủ động tới khách chưa từng gửi.
- Không hiện HTML gốc của thư.
- Tách phần mới của thư bằng mẫu, có thể sót kiểu trích dẫn lạ (bot vẫn đọc được nhưng dài hơn).
- Tệp trên 10 MB không được lưu.
- **Xuất tệp đội (NC10) bỏ qua kênh Email**: tệp đội không mang mật khẩu nên kênh không tạo lại được từ tệp.
- Thư Đã gửi chậm tới ~1 phút; thư lưu hỏng bị bỏ sau 3 lượt; thư tạm lỗi gửi đi bị bỏ sau ~73 phút.

## Kiểm với hộp thư thật (anh tự làm)

Chưa có hộp thư thật nào được thử; mọi kiểm tự động (test, e2e, eval) chạy với máy chủ thư giả trên `127.0.0.1`, chưa phủ TLS thật, SPF/DKIM, cách ghép luồng của Gmail và Outlook. Làm lần lượt với từng nơi, tích khi xong:

- [ ] **Gmail cá nhân** (mật khẩu ứng dụng)
- [ ] **Google Workspace**
- [ ] **Zoho** (đúng vùng dữ liệu)
- [ ] **Mail hosting cPanel** (Mắt Bão hoặc PA Việt Nam)

Mỗi nơi, kiểm đủ tám việc:

1. Nối kênh thành công qua hộp "Nối Email".
2. Gửi thư từ Gmail và từ Outlook tới hộp; bot trả lời trong 1 phút, **đúng luồng ở cả Gmail và Outlook** bên khách.
3. Thư bot nằm trong Đã gửi của hộp, **đúng một bản**.
4. Nhân viên trả lời từ webmail của hộp: hội thoại hiện "gửi từ hộp thư", bot im 10 phút.
5. Bật trả lời vắng mặt ở hộp khách: bot **không** trả lời thư vắng mặt.
6. Gửi thư chỉ CC hộp: hội thoại sang Cần người, nhãn "Chỉ được CC".
7. Đổi mật khẩu ứng dụng: kênh "Mất kết nối" lý do đăng nhập; "Nối lại" chạy lại.
8. Thư có tệp 5 MB và ảnh trong chữ ký: tệp vào, logo bị bỏ.

Nên xem thêm: thư bot không rơi vào spam của khách (SPF/DKIM của tên miền), trích dẫn hiển thị đẹp trên Gmail, Outlook, Apple Mail.
