---
name: office-export-pdf
description: Chuyển tệp Word, Excel hoặc PowerPoint sang PDF bằng LibreOffice theo yêu cầu.
---

<!-- Chỉnh từ dsh-skill-office (MIT), giấy phép ở skills-builtin/LICENSE-dsh-skill-office -->

# Xuất tệp Office sang PDF

Chuyển tệp Office cuối đã lưu sang một PDF mới bằng `soffice` có sẵn (LibreOffice không giao diện). Giữ tệp nguồn; PDF lấy tên tệp nguồn với đuôi `.pdf`. Đặt mỗi đường dẫn trong dấu nháy.

```text
soffice --headless --convert-to pdf --outdir <thư-mục> <tệp-office-cuối>
```

Kiểm kết quả lệnh, tệp ra không rỗng và có chữ ký `%PDF-` (ví dụ `head -c 5 <tệp.pdf>`), rồi báo đúng mức kiểm đó. Trừ khi người dùng yêu cầu kiểm sâu hơn, không vẽ ảnh hay cài công cụ để kiểm bản chuyển. Trang PDF của sổ tính theo thiết lập in của sổ tính; chỉ đổi khi được yêu cầu. Bản chuyển có thể khác ứng dụng gốc về phân trang hay phông.

Nếu xuất lỗi, giữ tệp nguồn dùng được và báo giới hạn. Không chuyển lặp lại một tệp nguồn không đổi. Chỉ khi cần ảnh hoặc kiểm bằng mắt mới dùng `office-render`; nạp nó trước việc riêng đó.

Gửi PDF bằng `attach_file` (ví dụ `attach_file { "path": "bao-cao.pdf" }`, tối đa 10 MB). Khi người dùng nhờ tệp Word hay PowerPoint, gửi PDF kèm theo làm bản xem.
