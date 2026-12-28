---
name: office-pptx
description: Tạo, đọc, sửa và kiểm bản trình bày PowerPoint (.pptx).
---

<!-- Chỉnh từ dsh-skill-office (MIT), giấy phép ở skills-builtin/LICENSE-dsh-skill-office -->

# Bản trình bày PowerPoint

Dùng `python-pptx` qua `python3` (đã cài sẵn; không cài thêm gói). Người dùng yêu cầu rõ thư viện khác thì theo. Thiếu thư viện thì chỉ báo khi nó chặn đúng việc được nhờ.

Giữ script và tệp kết quả trong thư mục làm việc. Tệp người dùng gửi nằm trong `uploads/`: đọc từ đó, không ghi đè, lưu bản sửa thành tệp mới. Viết slide bằng ngôn ngữ được yêu cầu và theo thiết kế của bản trình bày có sẵn khi sửa.

Đặt tên script theo việc, ví dụ `sua_pptx.py`; tránh tên trùng thư viện như `inspect.py`, `pptx.py`, `zipfile.py`.

## Đọc bản trình bày có sẵn

Trước khi sửa, đọc cấu trúc bằng `aris-office inspect`: cỡ slide, từng slide có layout, shape (id, tên, loại, chữ, vị trí theo cm), bảng, biểu đồ, ảnh, ghi chú. Thêm `--slide N` để xem một slide.

```text
aris-office inspect uploads/gioi-thieu.pptx --slide 2
```

## Sửa đúng chỗ, giữ định dạng

- Thay chữ: `aris-office replace` tìm trong khung chữ, ô bảng, nhóm shape và ghi chú; cụm vắt qua nhiều run vẫn tìm được, chữ mới mang định dạng của run chứa ký tự đầu của cụm. Chỉ thay khi khớp đúng một chỗ; nhiều chỗ thì lệnh trả `matches`, thu hẹp bằng `--slide N` hoặc thêm `--all`. Chữ thay (`--with`) nên là một dòng: xuống dòng hay tab trong chữ thay không thành ngắt dòng hay tab thật.
- Đổi thứ tự, xoá, nhân bản slide: `aris-office slides`. `--order` phải liệt kê mỗi slide đúng một lần; bản có phân mục (section) thì đổi thứ tự sẽ bỏ phân mục và lệnh báo trong `warnings`. `--duplicate N` chép slide N (kể cả ảnh) ngay sau nó, không chép ghi chú và hiệu ứng; slide có biểu đồ, SmartArt hay đối tượng nhúng thì không nhân bản được.

```text
aris-office replace uploads/gioi-thieu.pptx gioi-thieu-moi.pptx --find "2025" --with "2026" --all
aris-office slides gioi-thieu-moi.pptx gioi-thieu-sap-xep.pptx --order 1,3,2,4
aris-office slides gioi-thieu-sap-xep.pptx gioi-thieu-cuoi.pptx --delete 4
```

Việc khác thì viết script python-pptx: xem layout, run, ảnh, bảng, biểu đồ của slide trước khi sửa. Chỉ đổi nội dung được nhờ, giữ định dạng chữ lẫn lộn, lưu tệp mới. Dựng lại slide có thể làm mất hiệu ứng, SmartArt hay phần mở rộng không hỗ trợ.

## Tạo mới

Dùng `python-pptx` với chữ, bảng và biểu đồ sửa được. Dùng ảnh trong máy, không dùng địa chỉ ảnh trên mạng. Đặt rõ cỡ slide, cỡ chữ và dữ liệu biểu đồ.

Bản trình bày tối thiểu sửa được:

```python
from pptx import Presentation
from pptx.chart.data import CategoryChartData
from pptx.enum.chart import XL_CHART_TYPE
from pptx.util import Inches, Pt

presentation = Presentation()
presentation.slide_width = Inches(13.333)
presentation.slide_height = Inches(7.5)
slide = presentation.slides.add_slide(presentation.slide_layouts[6])
title = slide.shapes.add_textbox(Inches(0.6), Inches(0.4), Inches(12), Inches(0.8))
run = title.text_frame.paragraphs[0].add_run()
run.text = "Báo cáo quý"
run.font.size = Pt(30)
data = CategoryChartData()
data.categories = ["Q1", "Q2"]
data.add_series("Doanh thu", [12, 18])
slide.shapes.add_chart(XL_CHART_TYPE.COLUMN_CLUSTERED,
                       Inches(0.8), Inches(1.6), Inches(11.5), Inches(4.8), data)
presentation.save("bao-cao.pptx")
```

Dùng `Inches` hoặc `Cm` cho vị trí và kích cỡ, `Pt` cho cỡ chữ. Kiểm chữ và ảnh nằm trong slide, tiêu đề các slide nối thành mạch hợp lý, nhãn biểu đồ khớp số liệu gốc. Sửa tiêu đề đã tạo mà giữ nguyên các slide và biểu đồ khác:

```python
from pptx import Presentation

presentation = Presentation("bao-cao.pptx")
for shape in presentation.slides[0].shapes:
    if shape.has_text_frame and shape.text == "Báo cáo quý":
        shape.text_frame.paragraphs[0].runs[0].text = "Kết quả quý"
presentation.save("bao-cao-da-sua.pptx")
```

Căn đoạn không dời khung chữ: khi tiêu đề phải ở giữa slide, căn giữa cả đoạn lẫn khung chữ theo `presentation.slide_width`, rồi mở lại kiểm cả hai. Workbook nhúng của biểu đồ là một phần của tệp giao và phải có đúng dữ liệu. python-pptx không phải công cụ vẽ trang và không bảo đảm mọi tính năng PowerPoint còn nguyên sau khi sửa.

## Kiểm và gửi

Mở lại bản trình bày đã lưu bằng python-pptx hoặc `aris-office inspect` để kiểm số slide, nội dung, định dạng, dữ liệu biểu đồ, ghi chú được yêu cầu và phần phải giữ nguyên. Chạy `aris-office check <tệp>` trước khi gửi. Các kiểm này không cho biết chữ có vừa khung, độ tương phản hay độ trung thực khi hiển thị.

Nạp `office-render` khi người dùng cần ảnh hoặc kiểm bằng mắt, và khi việc được nhờ là style, khoảng cách, kích cỡ hay căn lề, trừ khi người dùng bảo bỏ qua.

Gửi bằng `attach_file` với đường dẫn thật của tệp cuối, ví dụ `attach_file { "path": "gioi-thieu-cuoi.pptx" }`. Gửi kèm PDF (`office-export-pdf`) hoặc ảnh 1–3 slide đầu (`office-render`) làm bản xem. Không gửi ảnh và báo cáo trung gian trừ khi người dùng hỏi.
