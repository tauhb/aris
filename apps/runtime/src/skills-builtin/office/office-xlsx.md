---
name: office-xlsx
description: Đọc, tạo, sửa và kiểm sổ tính Excel, dữ liệu và công thức (.xlsx).
---

<!-- Chỉnh từ dsh-skill-office (MIT), giấy phép ở skills-builtin/LICENSE-dsh-skill-office -->

# Sổ tính Excel

Dùng `python3` với `openpyxl` và `pandas` (đã cài sẵn; không cài thêm gói). Người dùng yêu cầu rõ thư viện khác thì theo. Thiếu thư viện thì chỉ báo khi nó chặn đúng việc được nhờ.

Giữ script, tệp làm việc và kết quả trong thư mục làm việc. Tệp người dùng gửi nằm trong `uploads/`: đọc từ đó, không ghi đè, lưu kết quả thành sổ tính mới.

Đặt tên script theo việc, ví dụ `sua_xlsx.py`; tránh tên trùng thư viện như `inspect.py`, `openpyxl.py`, `pandas.py`.

## Đọc sổ tính có sẵn

Trước khi sửa, đọc cấu trúc bằng `aris-office inspect`: tên sheet, vùng dữ liệu, ô gộp, số công thức và vài công thức đầu, vài dòng đầu (giá trị hoặc công thức), tên vùng, có biểu đồ hay ảnh không. `--sheet` để xem một sheet, `--max` để lấy nhiều dòng hơn.

```text
aris-office inspect uploads/doanh-thu.xlsx --sheet "Tổng hợp" --max 30
```

## Sửa ô, giữ định dạng

Ghi giá trị hay công thức vào ô bằng `aris-office set`: mỗi đối số `Sheet!Ô=giá trị` (thiếu `Sheet!` là sheet đang mở; tên sheet có dấu nháy thì viết `'Tên''s'!A1`). Giá trị bắt đầu bằng `=` là công thức; số thành số; `true`/`false` thành đúng/sai; thêm `'` ở đầu để ép thành chữ. Giá trị trông như số mà phải giữ số 0 đầu (số điện thoại, mã) thì thêm `'` ở đầu, ví dụ `"Khách!C2='0912345678"`, nếu không sẽ thành số và mất số 0. Style và định dạng số của ô giữ nguyên. Ô nằm trong vùng gộp thì ghi vào ô đầu vùng. Số thập phân viết bằng dấu chấm (`1.5`; `1,5` sẽ bị lưu thành chữ). Ngày không tự nhận: ghi bằng công thức, ví dụ `=DATE(2026,12,6)`. Công thức dùng dấu phẩy `,` làm dấu phân cách (không dùng `;`); hàm mới như XLOOKUP, FILTER cần tiền tố `_xlfn.` hoặc nên tránh. Thay chữ trong các ô chữ (không đụng công thức) bằng `aris-office replace`, thêm `--sheet` để giới hạn.

```text
aris-office set uploads/doanh-thu.xlsx doanh-thu-moi.xlsx "Tổng hợp!B3=120" "Tổng hợp!B10==SUM(B2:B9)"
```

Lệnh ghi qua openpyxl: tệp có pivot, slicer, timeline, ActiveX hay đối tượng nhúng thì kết quả có `warnings` (`aris-office replace` trên Excel cũng vậy); báo người dùng rằng các phần đó có thể mất và kiểm lại.

## Đọc và đổi dữ liệu bằng script

Dùng `openpyxl` cho sổ tính có sẵn và việc sửa ô hay style nhắm đích. Mở với `data_only=False` khi công thức phải còn. Xem tên sheet, kiểu ô bị ảnh hưởng, công thức, style, ô gộp và vùng được tham chiếu trước khi sửa. Mở lại tệp đã lưu để kiểm, kể cả phần người dùng muốn giữ nguyên.

Dùng pandas để phân tích và biến đổi dữ liệu. DataFrame không phải là sổ tính: xuất DataFrame đè lên tệp có sẵn có thể làm mất sheet, công thức, biểu đồ và định dạng. Ghi kết quả phân tích vào đúng vùng bằng openpyxl. `XlsxWriter` tạo được sổ tính mới nhưng không đọc hay sửa được sổ tính có sẵn.

```python
from openpyxl import Workbook
from openpyxl.styles import Font

workbook = Workbook()
sheet = workbook.active
sheet.title = "Doanh thu"
for row in [("Quý", "Doanh thu"), ("Q1", 12), ("Q2", 18), ("Tổng", "=SUM(B2:B3)")]:
    sheet.append(row)
for cell in sheet[1]:
    cell.font = Font(bold=True)
sheet.column_dimensions["A"].width = 18
sheet.column_dimensions["B"].width = 18
workbook.save("bao-cao.xlsx")
```

Giữ số, ngày, đúng/sai và mã định danh đúng kiểu dự định; định dạng không phải là đổi kiểu. Khi sửa, mở tệp có sẵn bằng `openpyxl.load_workbook("uploads/input.xlsx", data_only=False)`, đổi vùng được nhờ, lưu với tên mới. Tránh đi vòng qua DataFrame khi tính năng của sổ tính phải còn.

Ghi công thức không tính ra kết quả. openpyxl và XlsxWriter không tính công thức; `data_only=True` trả giá trị lưu sẵn có thể thiếu hoặc cũ. Khi cần kết quả mới, nạp `office-recalculate`. Không thay công thức được yêu cầu bằng hằng số, không báo giá trị cũ như kết quả vừa tính.

Không đổi tên `.xls`, `.xlsb`, tệp mã hoá hay tệp có macro thành `.xlsx`; chúng cần cách làm phù hợp. Không chạy được macro ở đây. `keep_vba=True` có thể giữ phần VBA trong luồng XLSM nhưng không bảo đảm mọi tính năng nâng cao còn nguyên. Giữ bản gốc và kiểm rõ các yêu cầu đó.

## Kiểm và gửi

Mở lại sổ tính đã lưu bằng openpyxl hoặc `aris-office inspect` để kiểm tên sheet, giá trị, kiểu, công thức, style và tổng theo dữ liệu gốc, kể cả phần phải giữ nguyên. Chạy `aris-office check <tệp>` trước khi gửi. Các kiểm này không tính công thức hay đánh giá giao diện.

Nạp `office-render` khi người dùng cần ảnh hoặc kiểm bằng mắt, và khi việc chính là giao diện như màu nền ô, căn chữ, khoảng cách hay kích cỡ, trừ khi người dùng bảo bỏ qua. Sổ tính mới và việc sửa dữ liệu hay công thức không cần vẽ trang chỉ vì có định dạng phụ như in đậm tiêu đề hay định dạng số.

Nạp `office-recalculate` khi cần kết quả công thức mới và `office-export-pdf` khi cần PDF. Gửi sau khi các kiểm dữ liệu được yêu cầu đã đạt.

Gửi bằng `attach_file` với đường dẫn thật của tệp cuối, ví dụ `attach_file { "path": "bao-cao.xlsx" }`. Không gửi script và báo cáo trung gian trừ khi người dùng hỏi.
