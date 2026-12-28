---
name: office-recalculate
description: Làm mới giá trị công thức của sổ tính và kiểm kết quả tính bằng LibreOffice.
---

<!-- Chỉnh từ dsh-skill-office (MIT), giấy phép ở skills-builtin/LICENSE-dsh-skill-office -->

# Tính lại công thức sổ tính

openpyxl ghi công thức nhưng không bao giờ tính. Để làm mới giá trị lưu sẵn, chuyển sổ tính bằng `soffice` có sẵn (LibreOffice không giao diện, đã cấu hình tính lại khi mở). Giữ bản gốc, ghi tệp mới vào một thư mục ra riêng. Đặt mỗi đường dẫn trong dấu nháy.

```text
mkdir -p da-tinh-lai
soffice --headless --convert-to xlsx --outdir da-tinh-lai <so-tinh.xlsx>
```

Tệp ra giữ tên gốc trong `da-tinh-lai/`; đổi tên nếu người dùng cần tên khác (không bao giờ dùng tên của bản gốc đã tải lên). Bản chuyển do LibreOffice ghi, nên kiểm lại style, độ rộng cột và tính năng bạn cần.

Kiểm kết quả bằng `python3` và openpyxl: mở cả với `data_only=False` lẫn `data_only=True`. Kiểm công thức còn nguyên và giá trị lưu sẵn khớp logic được yêu cầu, tổng mong đợi và kiểu ô. Kiểm các sheet, style và dữ liệu phải giữ nguyên. Chạy `aris-office check <tệp>` trên tệp ra. Tính lại không kiểm được logic nghiệp vụ hay bảo đảm tương thích tính năng riêng của Excel. Macro bị tắt ở đây.

Nếu lệnh lỗi hoặc tạo tệp rỗng, giữ sổ tính và giải thích là không làm mới được giá trị tính. Không thay công thức được yêu cầu bằng hằng số, không báo giá trị cũ hay thiếu như kết quả mới. Gửi tệp đã kiểm bằng `attach_file`.
