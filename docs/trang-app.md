# Trang App

Bot làm một trang web nhỏ (báo cáo, dashboard, bảng giá, sơ đồ) từ một tệp HTML tự chứa. Trang nằm trong space của bot: người trong space xem thử ngay ở mục **Trang App**; muốn gửi ra ngoài thì bot xin mở link công khai và người quản lý bot duyệt.

## Bot làm trang thế nào

- Skill dựng sẵn `trang-app` (`apps/runtime/src/skills-builtin/office/trang-app.md`) dạy bot cách viết trang và các giới hạn bên dưới.
- `publish_app({slug, title, html | path, assets?})`: đăng trang, mỗi lần gọi là một **phiên bản** mới. `html` là toàn bộ HTML; hoặc `path` là tệp `.html` trên máy của bot. `assets` là đường dẫn ảnh/phông trên máy; tên tệp là tên dùng trong trang: `<img src="asset/logo.png">`. Tên tự chuyển về chữ thường (`Logo.PNG` thành `logo.png`, trang phải tham chiếu bằng tên chữ thường), phần trước đuôi tối đa 64 ký tự.
- `publish_app` là thao tác ghi: bot ở chế độ **Hỏi** thì mỗi lần đăng có thẻ duyệt "<slug> · <tiêu đề>" (luật "Luôn cho phép" với mẫu `<slug>*` áp cho mọi lần đăng trang đó); lượt có dữ liệu từ bên ngoài vẫn đăng được bản riêng (không bị ép hỏi thêm), vì bản mới chưa ra ngoài space.
- Nội dung y hệt bản hiện tại thì không tạo bản mới (`unchanged`); chỉ đổi tiêu đề thì chỉ cập nhật tiêu đề.
- Đăng xong, chat có **thẻ xem trước** (ảnh nhỏ, tên, phạm vi xem, nút "Mở trang"); kết quả trả bot có `previewUrl` là trang chi tiết trong web (cần đăng nhập). `previewUrl` ghép từ `ARIS_BASE_URL` của `apps/runtime`: thiếu biến này thì runtime không có địa chỉ web để đưa bot.
- `list_apps()`, `read_app({slug, version?})`: bot xem trang đã có, đọc HTML để sửa tiếp. Bot chỉ thấy trang của chính mình.
- Trang chạy trong hộp cát: **không có mạng** (không `fetch`, form, iframe, CDN, ảnh từ web). Số liệu nhúng thẳng vào HTML. Thư viện chỉ nạp từ Aris:
  - `/a-lib/1/chart.umd.js` (Chart.js), `/a-lib/1/mermaid.min.js` (sơ đồ mermaid), `/a-lib/1/aris-app.css` (kiểu mặc định).
  - Thư viện đóng gói cùng bản Aris, bản `1` không đổi (`cache-control: immutable`); khi nâng thư viện thì đổi số bản.

## Phiên bản và ghim

- Giữ **20 bản** gần nhất mỗi trang; bản đang ghim không bị xoá.
- Tab **Phiên bản** ở trang chi tiết: dải bản (bản trên link, nhãn "đang ghim", bản mới nhất, bản khôi phục "từ vN", và dưới mỗi bản là ai viết: tên người khôi phục, hoặc bot kèm lượt chat đã viết), khung xem trước, người viết, cỡ. **Khôi phục** tạo bản mới từ bản đang xem, không xoá bản nào.
- Link công khai mặc định hiện **bản mới nhất**. Ghim một bản thì link giữ bản đó dù bot viết bản mới; dải bản báo "Link công khai đang hiện v1; bot vừa viết v2". Người điều khiển bot chọn một bản trên dải rồi bấm **Ghim bản vN lên link** (có khi trang công khai và bản đó chưa là bản ghim, kể cả bản mới nhất để link đứng yên khi bot viết tiếp); có bản ghim thì có **Bỏ ghim** (link quay về bản mới nhất). Bot xin công khai với `pin: true` thì ghim bản hiện tại.
- Xem nội bộ (`/app-preview/<trang>/<bản>`) cần đăng nhập và là thành viên space; không cộng lượt xem.

## Xin công khai và mật khẩu

- Bot gọi `request_public_app({slug, needPassword?, expiresAt?, pin?})`. Chat hiện **thẻ duyệt**: bản trên link, hạn dùng, mật khẩu, tình trạng link hiện tại; lượt có dữ liệu từ bên ngoài thì có cảnh báo xem kỹ nội dung. Thẻ chờ tối đa 24 giờ.
- Chỉ người **điều khiển được bot** (chủ bot, quản trị) mới thấy nút duyệt, dù ai trong thread cũng thấy thẻ.
- `needPassword: true`: người duyệt **tự gõ mật khẩu** trên thẻ (8 đến 128 ký tự). Bot không đặt, không biết và không được hỏi mật khẩu; mật khẩu đi thẳng từ trình duyệt tới API, không qua runtime, không vào lịch sử chat. Aris chỉ lưu bản băm scrypt, và role ứng dụng (`aris_app`) không đọc được cột băm.
- Duyệt lại một trang đã có mật khẩu mà bot không đòi mật khẩu thì **giữ mật khẩu cũ**. Bỏ mật khẩu chỉ làm được ở tab Chia sẻ.
- Người xem link có mật khẩu thấy form "Trang này cần mật khẩu."; sai thì "Mật khẩu chưa đúng."; sai **5 lần trong 15 phút** (theo IP và trang) thì khoá **15 phút tính từ lần sai thứ 5**: "Thử lại sau 15 phút." kể cả khi gõ đúng. Lượt thử được đếm trước khi kiểm mật khẩu, nên gửi nhiều yêu cầu cùng lúc cũng chỉ tối đa 5 lần tới hàm băm; bộ đếm nằm trong bộ nhớ từng tiến trình API. Đúng thì nhận cookie mở khoá 12 giờ, chỉ cho đường `/a/<khoá>`. Đổi mật khẩu hay đổi link làm cookie cũ hết hiệu lực.
- Tab **Chia sẻ** (chỉ người điều khiển bot sửa được): bật/thu hồi link, **Đổi link** (link cũ ngừng chạy ngay, trả 404 như link không có), mật khẩu, hạn dùng, website được nhúng, số lượt xem.

## Hạn dùng

- Đặt "Đến hết ngày" ở tab Chia sẻ, hoặc bot đề nghị `expiresAt` trên thẻ duyệt. Máy chủ từ chối hạn đã qua.
- Quá hạn, link trả **410** "Link đã hết hạn"; danh sách và tab Chia sẻ ghi "Đã hết hạn". Đổi hạn (hoặc chọn "Không hết hạn") thì link chạy lại, cùng khoá.

## Nhúng vào website

- Điền website được nhúng ở tab Chia sẻ, mỗi dòng một địa chỉ (cùng dạng với kênh Website, xem `docs/widget.md`: `https://tên-miền`, `https://*.tên-miền`, `http://localhost`/`127.0.0.1` để thử). Danh sách trống thì không website nào nhúng được.
- Trình duyệt chặn website ngoài danh sách nhờ CSP `frame-ancestors`. Bot không sửa được danh sách này.
- Trang **có mật khẩu không nhúng được** (cookie mở khoá không đi trong iframe khác site); tab Chia sẻ khoá ô nhập khi chọn cần mật khẩu.
- Mã nhúng: `<iframe src="https://…/a/<khoá>/" width="100%" height="640" style="border:0"></iframe>` (nút "Chép mã").

## Lượt xem

- Chỉ đếm khi máy chủ trả HTML của trang công khai thành công (GET). Không đếm: form mật khẩu, mật khẩu sai, 404, 410, tài sản, thư viện, xem nội bộ, HEAD.
- Không lưu gì về người xem (không IP, không cookie theo dõi); chỉ có tổng lượt và lần xem cuối.

## Tên miền riêng: `ARIS_APP_ORIGIN`

- **Khuyên dùng** một tên miền riêng cho trang App, ví dụ `ARIS_APP_ORIGIN=https://trang.cong-ty.vn` (đặt cho cả `apps/api` và `apps/runtime`; trỏ tên miền đó về cùng API). Không đặt thì link công khai dùng `ARIS_BASE_URL` (`<ARIS_BASE_URL>/a/<khoá>/`), ở cả API lẫn runtime. Khi đó `/a/*` chỉ phục vụ trên tên miền riêng, link công khai mang tên miền riêng, và trang của bot không bao giờ chạy trên tên miền đăng nhập của Aris.
- `/a-lib/*` phục vụ ở cả hai tên miền (tệp tĩnh); xem nội bộ chạy trên tên miền chính và lấy thư viện từ đó.
- Không đặt biến này thì trang chạy trên cùng tên miền với Aris và an toàn dựa vào CSP `sandbox` không có `allow-same-origin` (trang có origin rỗng: không đọc được cookie, `localStorage` hay gọi API của Aris), cùng `connect-src 'none'`, `form-action 'none'`, `frame-src 'none'`. Đó là một lớp duy nhất; trình duyệt cũ hay lỗi trình duyệt làm hỏng sandbox thì trang chạy cùng origin với Aris.
- Cổng phải khớp đúng: so `Host` với origin trong biến (kể cả cổng).
- Chạy sau proxy ở máy khác: đặt `ARIS_TRUST_PROXY=1` cho `apps/api` để bộ đếm mật khẩu sai lấy đúng IP người xem (xem "Chạy sau proxy" trong `docs/widget.md`).

## Giới hạn cỡ

| Mục | Giới hạn |
|---|---|
| HTML mỗi bản | 2 MB |
| Tệp kèm (`assets`) | tối đa 10 tệp, tổng 5 MB; png, jpg, webp, gif, svg, woff2, woff |
| Tên tệp kèm | chữ thường không dấu, số, `.`, `_`, `-`, bắt đầu bằng chữ hoặc số, không dấu cách |
| `slug` | `^[a-z0-9][a-z0-9-]{0,63}$` |
| Tiêu đề | 120 ký tự |
| Bản giữ lại | 20 bản gần nhất (cộng bản ghim) |
| Website được nhúng | 20 dòng |
| Mật khẩu | 8 đến 128 ký tự; sai 5 lần/15 phút thì khoá 15 phút |

Tài sản trả về với kiểu theo đuôi tên (không bao giờ `text/html`), `nosniff` và CSP `sandbox` riêng.

## An toàn, tóm tắt

- HTML của trang phục vụ với CSP: `sandbox allow-scripts allow-modals` (không `allow-same-origin`), `default-src 'none'`, script và style chỉ inline hoặc từ `/a-lib/1/`, ảnh từ `data:`, tài sản của trang và `/a-lib/1/`, không kết nối mạng, không form, không iframe, `base-uri 'none'`.
- Header chung: `nosniff`, `referrer-policy: no-referrer`, `cache-control: no-store`.
- Link sai, link đã đổi, đã thu hồi, trang đã lưu trữ: cùng một 404 (cùng thân, cùng header), không lộ trang có tồn tại hay không.
- **HTML trang lưu dạng rõ, không mã hoá** trong DB (cột `app_version.html`), khác tin nhắn và tệp (tệp kèm đi qua kho tệp mã hoá). Người vận hành có quyền đọc DB hay bản sao lưu đọc được nội dung mọi trang, kể cả trang chưa công khai. Không đưa bí mật hay dữ liệu cá nhân của khách vào trang; skill nhắc bot điều này.
