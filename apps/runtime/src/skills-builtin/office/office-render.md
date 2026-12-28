---
name: office-render
description: Vẽ ảnh trang được yêu cầu hoặc kiểm bố cục tệp Word, Excel, PowerPoint và PDF bằng LibreOffice.
---

<!-- Chỉnh từ dsh-skill-office (MIT), giấy phép ở skills-builtin/LICENSE-dsh-skill-office -->

# Ảnh trang và kiểm bố cục

Vẽ bằng `soffice` (LibreOffice không giao diện) và `pdftoppm` qua shell; kiểm bố cục bằng `pdftotext`. Các lệnh này có sẵn trên máy bot chuẩn của aris. Nếu thiếu một lệnh (ví dụ trên máy người dùng tự nối), báo người dùng thiếu lệnh nào, không tự cài hay dựng cách vẽ khác.

Ảnh trang là cho người dùng, không phải cho bạn: aris không có tool cho bạn xem tệp ảnh, và `read_file` chỉ đọc chữ, nên không bao giờ mở tệp PNG bằng nó. Gửi ảnh người dùng yêu cầu hoặc ảnh làm bản xem của tệp bạn gửi. Để tự kiểm tài liệu, đọc chữ của nó bằng `pdftotext` (bên dưới).

## Vẽ tệp đã lưu để giao

Vẽ tệp cuối đã lưu, không vẽ bản gốc của người dùng trong `uploads/` trừ khi chính tệp đó cần xem. Hai bước: chuyển sang PDF, rồi vẽ các trang cần.

```text
soffice --headless --convert-to pdf --outdir <thư-mục> <tệp-cuối>
pdftoppm -png -r 80 -f 1 -l 3 <thư-mục>/<tên>.pdf <thư-mục>/<tên>-trang
```

`-f` và `-l` chọn trang đầu và trang cuối (cùng một số khi chỉ cần một trang, ví dụ `-f 4 -l 4`); `pdftoppm` ghi `<tên>-trang-1.png` và tiếp theo (thêm số 0 ở đầu khi PDF có từ 10 trang). Tệp vào là PDF thì bỏ bước một. Đặt mỗi đường dẫn trong dấu nháy. Ảnh xuất theo yêu cầu thì để đúng thư mục được yêu cầu và giữ lại. Với sổ tính, PDF theo thiết lập in (ngắt trang, tỉ lệ) nên một sheet có thể thành nhiều trang; chỉ đổi thiết lập in khi người dùng yêu cầu.

## Kiểm bố cục bằng chữ

Sau khi chuyển sang PDF, in các trang cần kèm bố cục:

```text
pdftotext -layout -f 1 -l 3 <thư-mục>/<tên>.pdf -
```

Kiểm những gì chữ cho thấy được: số trang và chỗ ngắt trang, thứ tự tiêu đề, chữ bị cắt hay thiếu, cột bảng xuống dòng hay dính nhau, nhãn biểu đồ và trục, định dạng số. Để PDF tạm trong một thư mục riêng ở thư mục làm việc (ví dụ `mktemp -d ./.xem-truoc.XXXXXXXX`) và chỉ xoá thư mục đó khi xong, kể cả khi lỗi. Kiểm tệp cuối đã lưu, chỉ vẽ lại khi tệp nguồn đổi. Báo kết quả bằng chữ.

Chữ không cho thấy màu, độ tương phản, hình chồng nhau hay căn chỉnh chính xác. Khi việc cần những thứ đó, làm xong các kiểm bằng chữ rồi viết đúng một câu trạng thái: "Đã kiểm nội dung và cấu trúc; chưa kiểm được bằng mắt." Không tả những điểm ảnh bạn chưa thấy, không bao giờ nói đã kiểm bằng mắt.

## Vẽ lỗi hoặc trang trắng

Nếu `soffice` lỗi, hoặc `pdftotext` không in gì ở trang có nội dung, coi là công cụ vẽ hỏng. Kiểm một lần; không thử lại với trang, độ phân giải hay định dạng khác. Giữ tệp nguồn dùng được và các tệp đã được yêu cầu, làm xong các kiểm nội dung và dữ liệu, rồi dùng câu trạng thái ở trên.

LibreOffice có thể hiển thị khác Word, PowerPoint hay Excel. PDF hay ảnh không chứng nhận hiệu ứng, phát media, hay độ trung thực của ứng dụng gốc.

## Gửi bản xem cho người dùng

Khi gửi tệp Word hay PowerPoint, gửi kèm PDF hoặc ảnh 1–3 trang đầu bằng `attach_file` (mỗi tệp một lần gọi, ví dụ `attach_file { "path": "bao-cao-trang-1.png" }`). Không gửi tệp tạm hay báo cáo trừ khi người dùng hỏi.
