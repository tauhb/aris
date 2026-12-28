---
name: office-docx
description: Tạo, đọc, sửa và kiểm tài liệu Word (.docx).
---

<!-- Chỉnh từ dsh-skill-office (MIT), giấy phép ở skills-builtin/LICENSE-dsh-skill-office -->

# Tài liệu Word

Dùng `python-docx` qua `python3` (đã cài sẵn; không cài thêm gói). Người dùng yêu cầu rõ thư viện khác thì theo. Thiếu thư viện thì chỉ báo khi nó chặn đúng việc được nhờ.

Giữ script, tệp trung gian và tài liệu cuối trong thư mục làm việc. Tệp người dùng gửi nằm trong `uploads/`: đọc từ đó, không ghi đè, lưu bản sửa thành tệp mới. Viết bằng ngôn ngữ người dùng yêu cầu và giữ thiết kế của tài liệu có sẵn trừ khi được nhờ làm lại.

Đặt tên script theo việc, ví dụ `sua_docx.py`; tránh tên trùng thư viện như `inspect.py`, `docx.py`, `zipfile.py`.

## Đọc tài liệu có sẵn

Trước khi sửa, đọc cấu trúc bằng `aris-office inspect`: đoạn kèm số thứ tự và style, bảng, header và footer, số ảnh, có comment hay tracked changes không. Đừng giải nén tài liệu hay đọc XML để tìm chỗ sửa.

```text
aris-office inspect uploads/hop-dong.docx --max 80
```

## Sửa đúng chỗ, giữ định dạng

Thay chữ bằng `aris-office replace`. Lệnh tìm cả cụm vắt qua nhiều run; chữ mới mang định dạng của run chứa ký tự đầu của cụm, các run khác giữ nguyên. Mặc định không phân biệt hoa thường. Lệnh chỉ thay khi khớp đúng một chỗ; nhiều chỗ thì trả danh sách `matches` để bạn thu hẹp cụm tìm, hoặc thêm `--all` khi người dùng muốn thay hết. Lệnh tìm trong thân bài, bảng (kể cả bảng lồng), khung chữ, và header/footer mặc định của mỗi section (không gồm header/footer trang đầu, trang chẵn, chú thích cuối trang, chú thích cuối bài). Chữ trong hyperlink, bản sửa đang theo dõi (`w:ins`), content control (`w:sdt`), smart tag và trường đơn (`w:fldSimple`) không được tìm: lệnh báo không thấy dù chữ hiện trên trang. Chữ trong khung chữ thường lưu hai lần (bản chính và bản dự phòng) nên một cụm nhìn thấy cho 2 chỗ khớp; dùng `--all` cho trường hợp này. Lệnh có thể đổi phần hiển thị của trường phức (ngày, số trang, mục lục) nhưng Word sẽ tính lại; đừng dùng `replace` để sửa giá trị trường. Chữ thay (`--with`) nên là một dòng: xuống dòng hay tab trong chữ thay không thành ngắt dòng hay tab thật.

```text
aris-office replace uploads/hop-dong.docx hop-dong-da-sua.docx --find "Công ty ABC" --with "Công ty XYZ" --all
```

Việc khác (thêm đoạn, bảng, đổi style, sửa một phần của cụm có nhiều định dạng) thì viết script python-docx: xác định chỗ sửa theo chữ hoặc vị trí, chỉ xem run và định dạng của chỗ đó. Tiêu đề có thể chỉ là đoạn thường, không có style Title hay thuộc tính tiêu đề. Sửa đúng run cần sửa; gán `.text` cho cả đoạn sẽ xoá định dạng các run. Lưu tệp mới. Với việc sửa chữ thông thường, không liệt kê mục ZIP, không đổ XML, không xem thuộc tính lõi, header hay footer không liên quan. Chỉ đào sâu khi có lỗi cụ thể, chỗ sửa không rõ, tính năng không hỗ trợ, hoặc người dùng yêu cầu. Dựng lại tài liệu từ đầu có thể làm mất tính năng không hỗ trợ.

## Tạo mới

Dùng style đoạn cho tiêu đề và thân bài. Cho bảng vừa với phần chứa nó, tính cả ô gộp và bảng lồng. Chữ Trung, Nhật, Hàn có thể cần đặt phông `w:eastAsia` ngoài `run.font.name`; tên phông không bảo đảm có đủ glyph hay hiển thị đúng.

```python
from docx import Document

document = Document()
document.add_heading("Báo cáo dự án", level=0)
document.add_paragraph("Tóm tắt", style="Heading 1")
document.add_paragraph("Nội dung được yêu cầu.")
document.save("bao-cao.docx")
```

python-docx không phân trang hay vẽ trang. Không biến việc thay chữ, tô màu chữ hay comment thành tracked changes. Khi bản sửa thật (revision) hoặc tính năng OOXML không hỗ trợ là quan trọng, giữ nguyên các phần đó của gói và kiểm đúng việc được nhờ, không âm thầm bỏ đi. Khi tự ghi các phần của gói, tạo ZIP mới và chép mỗi mục không đổi đúng một lần; thêm mục thay thế vào ZIP cũ sẽ trùng tên và làm hỏng tệp.

## Kiểm và gửi

Mở lại tài liệu đã lưu bằng python-docx hoặc `aris-office inspect` để kiểm nội dung được yêu cầu, định dạng liên quan và phần phải giữ nguyên. Chạy `aris-office check <tệp>` trước khi gửi (các lệnh ghi của `aris-office` đã tự kiểm). Đạt thì dừng kiểm và gửi; ngoài `aris-office check`, không thêm kiểm ZIP, liệt kê gói hay xem metadata như bước thường lệ.

Nạp `office-render` khi người dùng cần ảnh hoặc kiểm bằng mắt. Khi việc được nhờ là style, màu chữ, khoảng cách, kích cỡ hay căn lề, nạp `office-render` và kiểm trang đã đổi kể cả khi không được nhờ riêng, trừ khi người dùng bảo bỏ qua.

Gửi bằng `attach_file` với đường dẫn thật của tệp cuối, ví dụ `attach_file { "path": "bao-cao.docx" }`. Gửi kèm PDF (`office-export-pdf`) hoặc ảnh 1–3 trang đầu (`office-render`) làm bản xem. Không gửi tệp kiểm tra tạm trừ khi người dùng hỏi.
