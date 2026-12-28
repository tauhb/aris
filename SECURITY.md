# Bảo mật

## Báo lỗ hổng

**Đừng mở issue công khai.** Vào tab **Security** của repo, chọn **Report a vulnerability**. Kèm phiên bản, các bước tái hiện và mức ảnh hưởng.

Aris là bản alpha do một nhóm rất nhỏ duy trì: chúng tôi cố trả lời trong 7 ngày, chưa có chương trình thưởng. Chỉ bản mới nhất được vá.

Chỉ thử trên máy của bạn, đừng thử trên máy chủ của người khác.

## Cần biết khi tự cài

- **Aris giữ Docker socket, tức ngang quyền quản trị máy.** Dùng máy riêng cho Aris.
- Bot có thể chạy lệnh và mở web. Giữ chế độ duyệt việc rủi ro, đặc biệt với bot nói chuyện với khách.
- Khoá mã hoá nằm trong `.env`. Mất khoá là mất dữ liệu; lộ khoá cùng bản sao database là lộ dữ liệu.
- `pnpm dev` chỉ để thử trên máy mình, đừng mở ra Internet.
