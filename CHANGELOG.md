# Thay đổi

Mỗi bản phát hành một mục `## x.y.z`, mới nhất ở trên. `arisctl upgrade` in các mục từ bản đang cài tới bản mới.

## 0.1.0

Bản tự cài đầu tiên.

- Cài bằng một lệnh trên Ubuntu 22.04+ hoặc Debian 12+, có tên miền (HTTPS tự động) hoặc thử trên `localhost`.
- Nhận quyền chủ bằng liên kết dùng một lần; người khác chỉ vào được bằng lời mời.
- Sao lưu mã hoá mỗi ngày, đẩy thêm sang kho kiểu S3; khôi phục sang máy khác bằng bộ khoá khôi phục.
- `arisctl upgrade`: nâng cấp có sao lưu trước, hỏng thì chỉ đường về bản cũ.
- Gửi tệp tới 50 MB trong chat, bot cũng gửi ra được tới 50 MB (gửi ra kênh ngoài có trần riêng: Telegram và email 20 MB, kênh khác 10 MB; vượt trần ở kênh Thành viên thì nhắn một câu kèm link mở Aris). Máy ngoài cần cập nhật `aris-hand` mới nhận được tệp trên 10 MB.
- Thùng rác tệp: người gửi, chủ bot và quản trị xoá được tệp, giữ 30 ngày, khôi phục được. Bản bot đã chép vào máy của nó không bị xoá.
