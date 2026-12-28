# Khung chat nhúng website (kênh Website)

Kênh `web_widget` cho khách trên website của công ty chat với bot Chăm sóc khách. Khung chat là một iframe do dịch vụ kênh (`apps/channels`) phục vụ, nên CSS và script của website không chạm được vào khung. Mọi thứ khác (người trực, giờ làm việc, chuyển người, Kho kiến thức, duyệt trước khi gửi, giới hạn của kênh) dùng chung với các kênh khách khác.

## Cài đặt cho máy chủ

Đặt `ARIS_CHANNELS_PUBLIC_URL` là địa chỉ công khai (https) của dịch vụ kênh, cho **cả** `apps/channels` và `apps/api`. API dùng biến này để hiện mã nhúng và khung xem trước ở trang cài đặt; thiếu thì trang cài đặt báo chưa có mã nhúng. Bản tự cài tự đặt `https://<tên miền>/channels` (proxy cắt tiền tố), không phải điền.

### Chạy sau proxy

Giới hạn theo IP cần đúng IP của khách. Dịch vụ kênh đứng sau proxy hay cân bằng tải ở máy khác (nginx, Caddy, load balancer của nhà cung cấp) thì đặt `ARIS_TRUST_PROXY=1` cho `apps/channels` (giống `apps/api`): máy chủ lấy mục **bên phải nhất** của `X-Forwarded-For`, mục do proxy gần nhất thêm. Proxy phải ghi thêm vào header này (vd. nginx `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`) và dịch vụ kênh không được mở thẳng ra Internet, nếu không ai cũng tự đặt được IP. Không đặt biến này thì máy chủ lấy địa chỉ socket, chỉ tin `X-Forwarded-For` khi proxy chạy cùng máy (socket là `127.0.0.1` hay `::1`); proxy ở máy khác mà không đặt biến thì mọi khách bị tính chung một IP của proxy.

## Nhúng vào website

1. Cài đặt → Kênh → Nối kênh → **Website**. Đặt tên kênh, chọn bot trả lời, điền danh sách website được nhúng.
2. Ở chi tiết kênh, bấm **Chép mã** và dán một dòng này vào cuối trang (trước `</body>`), trên mọi trang muốn có nút chat:

```html
<script src="https://kenh.cong-ty.vn/w/<khoá>/loader.js" async></script>
```

Loader thêm nút chat tròn ở góc dưới (trái hoặc phải theo cài đặt); bấm thì mở khung 380 × 620 px, trên điện thoại (màn rộng dưới 480 px) khung phủ toàn màn hình.

**Đổi khoá** (chi tiết kênh): mã nhúng cũ ngừng chạy ngay (luồng sự kiện đang mở bằng khoá cũ cũng bị đóng), phải dán mã mới vào từng website. Dùng khi mã bị dán ở nơi không mong muốn.

## Danh sách website được nhúng

Mỗi dòng một địa chỉ, tối đa 20 dòng. Dạng hợp lệ:

| Dạng | Ví dụ | Khớp |
|---|---|---|
| `https://tên-miền[:cổng]` | `https://an-phat.vn` | đúng địa chỉ đó |
| `https://*.tên-miền` | `https://*.an-phat.vn` | máy chủ (cấu hình, loader) nhận đúng **một** mức tên miền con: `shop.an-phat.vn` khớp, `a.b.an-phat.vn` và `an-phat.vn` không khớp |
| `http://localhost[:cổng]`, `http://127.0.0.1[:cổng]` | `http://localhost:3000` | chỉ để thử trên máy |

Lưu ý với dạng `*.`: CSP `frame-ancestors https://*.an-phat.vn` của trình duyệt khớp tên miền con **mọi mức** (`a.b.an-phat.vn` cũng được nhúng), còn máy chủ chỉ nhận một mức. Website ở tên miền con sâu hơn vì thế không có nút chat (loader không đọc được cấu hình); tự nhúng thẳng iframe thì trình duyệt cho nhúng nhưng khung chỉ hiện "Website này chưa được phép nhúng" (máy chủ xét `Referer`; trang chặn hẳn `Referer` thì máy chủ không xét được và khung vẫn chạy). Cần tên miền con sâu hơn thì thêm dòng riêng, vd. `https://*.b.an-phat.vn` hoặc `https://a.b.an-phat.vn`.

Danh sách **trống** thì không website nào nhúng được. Website ngoài danh sách: loader không đọc được cấu hình (CORS chỉ mở cho website trong danh sách) nên không hiện nút; nhúng thẳng iframe thì trình duyệt chặn nhờ CSP `frame-ancestors`.

## Khách và hội thoại

- Khách **ẩn danh**: lần đầu, khung sinh một mã khách 32 byte ngẫu nhiên và giữ trong `localStorage` của iframe. Máy chủ chỉ lưu bản băm `sha256` của mã; hội thoại hiện trong hộp thư với tên "Khách web #a1b2" (4 ký tự đầu của bản băm), cùng trang khách đang xem (chỉ tên miền và đường dẫn, không tham số).
- `localStorage` của iframe bị trình duyệt **phân vùng theo website**: quay lại cùng website thì thấy hội thoại cũ, website khác (dù cùng kênh) là khách mới. Chế độ riêng tư chặn `localStorage` thì mã chỉ sống tới khi đóng tab. **Safari xoá dữ liệu của iframe bên thứ ba sau 7 ngày khách không tương tác**: khách đó thành khách mới, hội thoại cũ vẫn còn trong hộp thư.
- **Hỏi thông tin khách**: Không hỏi, Hỏi (khách bỏ qua được), hoặc Bắt buộc trước khi chat; chọn các mục Tên, Số điện thoại (8–15 chữ số), Email. Thông tin hiện ở cột thông tin khách trong hộp thư; khách điền tên thì hội thoại mang tên đó.
- **Tệp**: bật "Cho khách gửi ảnh và tệp" thì khách gửi được png, jpg, webp, gif, pdf, docx, xlsx, txt, tối đa 10 MB mỗi tệp. Kiểu tệp xét theo byte đầu tệp, không theo đuôi. Link tải tệp bot gửi có chữ ký, hạn 24 giờ.
- **Chữ chạy dần**: khách thấy câu trả lời của bot hiện dần. Chữ chạy chỉ lấy từ bản đã che bí mật của runtime (giá trị trong Bí mật của space và khoá theo tiền tố không bao giờ tới khung, kể cả khi bị cắt ngang hai mẩu). Kênh bật **Duyệt trước khi gửi** thì không có chữ chạy: khách chỉ thấy tin sau khi người trực bấm Gửi.
- Tin người trực gửi từ hộp thư hiện với nhãn "Tên · Nhân viên". Cấu hình `hideStaffName` của kênh làm nhãn chỉ còn "Nhân viên" (máy chủ đã hỗ trợ, trang cài đặt chưa có công tắc). Ghi chú nội bộ không bao giờ tới khung.
- Công tắc **Chăm sóc khách** của công ty tắt thì khung báo "Hiện chưa nhận tin" và máy chủ từ chối tin mới.

## Giới hạn

Theo IP, đếm trong bộ nhớ của **từng tiến trình** dịch vụ kênh (chạy nhiều tiến trình thì mỗi tiến trình đếm riêng; khởi động lại thì đếm lại từ đầu):

| Việc | Giới hạn |
|---|---|
| Mở phiên (`POST session`) | 20 lần/giờ |
| Gửi tin (`POST messages`) | 30 tin/phút |
| Tải tệp lên (`POST files`) | 20 tệp/giờ (thêm 20 tệp/giờ mỗi khách) |
| Xin vé luồng sự kiện (`POST stream-ticket`) | 60 lần/giờ |
| Luồng sự kiện mở cùng lúc (`GET stream`) | 3 luồng mỗi khách (mở luồng thứ tư thì luồng cũ nhất nhường chỗ), 20 luồng mỗi IP |

Khách mở hơn 3 tab: tab có luồng cũ nhất nhận sự kiện `stream.closed` (`displaced`), hiện dòng "Đang mở ở tab khác" và **thôi nối lại**; khi khách xem lại tab đó (chuyển sang tab, hoặc bấm vào khung) thì khung xin vé mới, tải lại lịch sử và nối lại một lần. Tab ẩn không bao giờ tự nối lại, nên nhiều tab mở sẵn không đốt vé của cả IP. Kênh đổi khoá hay bị ngắt thì luồng nhận `stream.closed` (`key_rotated`, `channel_off`), khung về trạng thái "Hiện chưa nhận tin" và không nối lại.

Vượt giới hạn: máy chủ trả 429 kèm câu tiếng Việt và `Retry-After`. Tin khách gom 2 giây trước khi bot trả lời. Giới hạn tin của kênh (cài ở chi tiết kênh) và trần chi phí của công ty, bot (Ngân sách, NC15) áp dụng như mọi kênh.

## Cảnh báo an toàn

**Danh sách website không chặn được người gọi bằng script.** Nó chỉ chặn trình duyệt nhúng khung từ website lạ. Ai có mã nhúng (mã nằm công khai trong mã nguồn website) đều gọi thẳng được API `/w/<khoá>/…` bằng `curl` hay script, tự đặt header `Origin` tuỳ ý. Hàng rào thật là **giới hạn theo IP, giới hạn tin của kênh và trần chi phí**: đặt trần chi phí cho bot trả lời khách trước khi nhúng lên website đông người.

Bot trả lời khách chạy ở chế độ khách: chỉ có các tool được phép cho khách, mọi lượt bị coi là nhiễm (chữ đến từ người ngoài). Không để trong Bí mật hay Kho kiến thức phần "Dành cho khách" điều gì khách không được biết.
