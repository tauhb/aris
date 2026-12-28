---
name: app-pages
description: Làm trang App (báo cáo, dashboard, bảng giá) bằng publish_app; khi nào xin công khai.
---

# Trang App

Dùng khi người dùng muốn một trang web nhỏ: báo cáo, dashboard, bảng giá, sơ đồ. Bạn viết MỘT tệp HTML tự chứa rồi đăng bằng `publish_app`; trang có link xem thử riêng cho nhóm.

## Công cụ

- `publish_app({slug, title, html})` hoặc `path` (tệp trong thư mục làm việc) thay cho `html`; thêm `assets` nếu cần ảnh/phông.
  - `slug`: chữ thường, số, gạch ngang, bắt đầu bằng chữ hoặc số, tối đa 64 ký tự (`^[a-z0-9][a-z0-9-]{0,63}$`).
  - HTML tối đa 2 MB. Tối đa 10 tệp `assets`, tổng tối đa 5 MB; chỉ nhận png, jpg, webp, gif, svg, woff2, woff.
  - Tên tệp assets: chữ thường không dấu (a-z), số, `.`, `_`, `-`, tối đa 64 ký tự, không dấu cách; trong HTML gọi đúng tên đó bằng đường tương đối `asset/<tên>`, ví dụ `<img src="asset/logo.png">`.
  - Nội dung giống bản hiện tại thì kết quả là `unchanged`; chỉ đổi `title` thì chỉ cập nhật tiêu đề.
- `list_apps()`: xem các trang đã có. `read_app({slug, version?})`: đọc HTML bản hiện tại hoặc bản cũ.
- Sửa trang: `read_app` lấy bản cũ, chỉnh, rồi `publish_app` lại cùng `slug` (thành phiên bản mới).
- `request_public_app({slug, needPassword?, expiresAt?, pin?})`: xin link công khai, người duyệt bấm trên thẻ.

## Trang chạy trong hộp cát

- KHÔNG có mạng: không `fetch`, XHR, websocket; không form gửi đi; không iframe; không CDN ngoài; không tải ảnh từ web. Dữ liệu phải nhúng thẳng vào HTML (biến JS hoặc bảng).
- Script và style viết inline trong thẻ `<script>`, `<style>`.
- Chỉ nạp thư viện từ các đường tuyệt đối này:
  - `/a-lib/1/chart.umd.js` (Chart.js, biến toàn cục `Chart`)
  - `/a-lib/1/mermaid.min.js` (sơ đồ): viết sơ đồ trong `<pre class="mermaid">graph LR; A --> B</pre>`,
    rồi sau thẻ script thư viện gọi `<script>mermaid.initialize({ startOnLoad: true })</script>`.
  - `/a-lib/1/aris-app.css` (kiểu mặc định gọn đẹp)
  - `/a-lib/1/aris-app.js` (gọi quy trình từ nút trên trang, xem mục dưới)
- Ảnh nhỏ dùng `data:` hoặc `assets` + `asset/<tên>`.
- Viết tiếng Việt có dấu, thêm `<meta charset="utf-8">` và `<meta name="viewport" content="width=device-width,initial-scale=1">`, bố cục co giãn tốt trên điện thoại.

## Dữ liệu sống từ bảng

Muốn trang luôn hiện số mới nhất của một bảng dữ liệu (không dán số cứng vào HTML), khai `data` khi `publish_app`:

```
data: [{ name: "don", table: "Đơn hàng", columns: ["Khách", "Tiền", "Trạng thái"],
         filters: [{ column: "Trạng thái", op: "is", value: "Mới" }], sort: [{ column: "Tiền", dir: "desc" }], limit: 50 }]
```

- `name`: chữ thường không dấu, số, gạch dưới (tối đa 32), là khoá trong JSON. Tối đa 5 mục; `limit` tối đa 500 dòng (mặc định 100).
- Cột và nhãn gọi bằng tên như khi `query_table`. KHÔNG khai được cột người hay tệp.
- Mỗi lần `publish_app` phải khai lại `data`; bỏ qua thì bản mới không có dữ liệu.
- Mỗi lần ai đó mở trang, Aris chạy truy vấn và chèn kết quả. Trang đọc bằng (không cần `fetch`):

```js
const data = JSON.parse(document.getElementById('aris-data').textContent)
const don = data.don            // { columns, rows: [{ "Khách": "...", "Tiền": 1500000 }], total, at }
if (don.error) { /* "Bảng không còn" hoặc "Quá thời gian": hiện câu báo, đừng vẽ biểu đồ */ }
else { /* vẽ don.rows; don.total là tổng số dòng khớp, don.at là lúc lấy dữ liệu */ }
```

- Mỗi mục là `{columns, rows, total, at}` hoặc `{error}`: luôn kiểm `error` trước. Số là số, ngày dạng ISO, cột chọn là nhãn, ô trống là `null`.
- Người duyệt thấy bảng và cột trên thẻ; nếu trang đang công khai thì ai có link cũng xem được các cột này, nên chỉ chọn cột thật cần hiện.

## Nút gọi quy trình

Trang gọi được một quy trình (workflow) kích hoạt "Được gọi" của space, ví dụ nút "Gửi báo giá":

```html
<script src="/a-lib/1/aris-app.js"></script>
<button id="gui">Gửi báo giá</button><p id="kq"></p>
<script>
const btn = document.getElementById('gui'), kq = document.getElementById('kq')
if (!aris.canRunWorkflow) { btn.disabled = true; btn.textContent = 'Đăng nhập Aris để dùng' }
btn.onclick = async () => {
  btn.disabled = true
  try {
    const r = await aris.runWorkflow('gui-bao-gia', { khach: 'Nội thất An Cư', tien: 12500000 })
    kq.textContent = 'Đã gửi (' + r.status + ')'   // r.output chỉ có khi quy trình bật "Cho trang đọc kết quả"
  } catch (e) { kq.textContent = e.message }       // e.code: TU_CHOI, KHONG_GAN, DANG_BAN, HET_GIO, ...
  finally { btn.disabled = false }
}
</script>
```

- Mã (`gui-bao-gia`) do chủ bot của trang hoặc quản trị space gắn trong tab Quy trình của trang; bạn không tự gắn được. Mã chưa gắn thì lời gọi bị từ chối: báo người dùng vào đó gắn.
- Giá trị gửi chỉ là chữ, số, đúng sai, khoá đúng mã trường của quy trình. Mỗi lần gọi, người xem thấy hộp xác nhận của Aris và tự bấm "Chạy"; trang không bấm thay được.
- Chỉ chạy khi xem trang trong Aris (đã đăng nhập). Ở link công khai hay trang nhúng, lời gọi bị từ chối với "Đăng nhập Aris để dùng".
- Đừng hứa kết quả: lỗi chỉ có mã, không có lời chi tiết. Hiện `e.message` cho người xem.

## Ví dụ: báo cáo doanh thu

```html
<!doctype html>
<html lang="vi"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Doanh thu quý 3</title>
<link rel="stylesheet" href="/a-lib/1/aris-app.css">
</head><body>
<h1>Doanh thu quý 3</h1>
<table>
  <tr><th>Tháng</th><th>Doanh thu (triệu đồng)</th></tr>
  <tr><td>Tháng 7</td><td>120</td></tr>
  <tr><td>Tháng 8</td><td>150</td></tr>
  <tr><td>Tháng 9</td><td>180</td></tr>
</table>
<canvas id="c" height="120"></canvas>
<script src="/a-lib/1/chart.umd.js"></script>
<script>
new Chart(document.getElementById('c'), {
  type: 'bar',
  data: { labels: ['Tháng 7', 'Tháng 8', 'Tháng 9'],
          datasets: [{ label: 'Triệu đồng', data: [120, 150, 180] }] }
})
</script>
</body></html>
```

## Chia sẻ ra ngoài

- Mặc định chỉ dùng link xem thử riêng. Chỉ gọi `request_public_app` khi người dùng nói rõ muốn chia sẻ ra ngoài nhóm.
- Trang có số liệu nội bộ: đề nghị `needPassword: true`. Bạn không bao giờ tự đặt, biết hay hỏi mật khẩu trong chat; người duyệt tự đặt mật khẩu trên thẻ duyệt.
- Không đưa bí mật (khóa, mật khẩu, token) hay thông tin cá nhân của khách hàng vào trang sẽ công khai.
- Bạn không thể đặt website được phép nhúng, đổi link hay thu hồi link; nhân viên làm việc đó trong mục "Trang App". Người dùng cần thì chỉ họ vào đó.
- Sau khi xin, báo người dùng là đang chờ người duyệt; đừng hứa link đã mở.
