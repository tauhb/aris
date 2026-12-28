---
name: office
description: Tạo, sửa, đọc, kiểm hoặc chuyển đổi tệp Word, Excel, PowerPoint và PDF. Nạp trước để chọn đúng cách làm.
---

<!-- Chỉnh từ dsh-skill-office (MIT), giấy phép ở skills-builtin/LICENSE-dsh-skill-office -->

# Chọn cách làm việc Office

Gọi tool `skill` với tên skill theo loại tệp trước khi tạo, đọc hay sửa tệp Office. Việc chỉ vẽ trang, xuất PDF hay tính lại công thức thì chỉ cần skill của việc đó.

- Tạo, đọc, sửa: `office-docx` (Word), `office-pptx` (PowerPoint), `office-xlsx` (Excel).
- Ảnh trang, kiểm bằng mắt, hoặc việc chủ yếu về bố cục, khoảng cách, kích cỡ, căn lề: `office-render`, kể cả khi người dùng không nói rõ cần kiểm hình.
- Làm mới kết quả công thức của bảng tính: `office-recalculate`.
- Xuất tệp Office sang PDF: `office-export-pdf`.

Người dùng bảo bỏ bước vẽ trang thì bỏ. Tệp mới, sửa nội dung, công thức và định dạng phụ như in đậm dòng tiêu đề hay định dạng số không cần vẽ trang, trừ khi người dùng muốn kiểm bằng mắt. Không nạp lại skill đã nạp.

## Lệnh `aris-office`

Máy bot chuẩn của aris có lệnh `aris-office` cho các việc hay gặp, khỏi phải viết script. Lệnh in một dòng JSON; mã thoát 0 là xong, 1 là việc không thành (đọc `error`, hoặc `errors` với `check`), 2 là sai đối số hoặc tệp.

```text
aris-office inspect <tệp> [--slide N] [--sheet TÊN] [--max N]
aris-office check <tệp>
aris-office replace <vào> <ra> --find "chữ cũ" --with "chữ mới" [--all] [--slide N] [--sheet TÊN] [--match-case]
aris-office set <vào.xlsx> <ra.xlsx> "Sheet1!B3=120" "Sheet1!B4==SUM(B1:B3)"
aris-office slides <vào.pptx> <ra.pptx> --order 3,1,2
```

- `inspect`: đọc cấu trúc (đoạn, bảng, header của Word; sheet, công thức, dòng mẫu của Excel; slide, shape, ghi chú của PowerPoint). Dùng trước khi sửa tệp có sẵn, thay cho giải nén hay đọc XML.
- `check`: tìm lỗi làm Word, Excel, PowerPoint báo tệp hỏng hoặc không mở được (ZIP hỏng, trùng mục, thiếu khai kiểu nội dung, XML sai, quan hệ gãy, tên sheet sai, id slide trùng). Chạy trên mọi tệp Office trước khi gửi; có lỗi thì sửa rồi kiểm lại, không gửi tệp hỏng.
- `replace`, `set`, `slides` (`--order`, `--delete`, `--duplicate`) luôn ghi ra tệp mới, không ghi đè tệp vào, không ghi vào `uploads/`, và tự chạy `check` trên tệp ra.

## Quy tắc chung cho mọi việc Office ở đây

- Tệp người dùng gửi nằm trong `uploads/`. Không bao giờ ghi đè hay sửa tại chỗ: lưu kết quả với tên mới (ví dụ `bao-cao-da-sua.docx`) và nói rõ tệp nào là kết quả.
- Mọi việc chạy trên máy của bạn qua shell: `python3` (python-docx, openpyxl, python-pptx, pandas), `aris-office`, `soffice` (LibreOffice không giao diện), `pdftoppm`, `pdftotext`, `pandoc`. Các lệnh này có sẵn trên máy bot chuẩn của aris; không `pip install` hay `apt install` gì. Trên máy người dùng tự nối có thể thiếu: kiểm bằng `command -v aris-office`, `command -v soffice` hoặc `python3 -c 'import docx'`. Thiếu `aris-office` thì làm bằng script thư viện như skill theo loại tệp hướng dẫn; thiếu thứ khác thì báo người dùng thiếu gì thay vì tự cài. Macro đã bị tắt; không chạy hay bật macro.
- Gửi tệp xong cho người dùng bằng tool `attach_file` (`{ "path": "bao-cao.docx" }`, tối đa 10 MB). Với Word và PowerPoint, gửi kèm PDF hoặc ảnh 1–3 trang đầu (xem `office-render` và `office-export-pdf`) để người dùng xem được mà không cần mở Office. Không gửi script, tệp tạm hay ảnh kiểm tra trừ khi được hỏi.
