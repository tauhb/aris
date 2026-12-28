# Đóng góp cho Aris

Cảm ơn bạn đã muốn góp sức. Báo lỗi rõ ràng, sửa tài liệu và kể trải nghiệm dùng thật đều có ích như viết mã.

## Trước khi viết mã

- **Sửa lỗi nhỏ, sửa tài liệu:** gửi pull request luôn.
- **Tính năng mới, đổi giao diện, đổi cấu trúc database:** mở issue bàn trước, để bạn không mất công vô ích.
- Pull request đầu tiên cần đồng ý [CLA](CLA.md).

## Báo lỗi

Ghi: bạn làm gì, mong thấy gì, thực tế thấy gì, phiên bản hoặc commit, và log liên quan. **Xoá API key, mã đăng nhập và nội dung chat riêng** trước khi dán.

## Dựng môi trường

Làm theo mục "Chạy thử trên máy" trong [README](README.md).

| Thư mục | Nội dung |
|---|---|
| `apps/web` | Giao diện (React) |
| `apps/api` | API cho web và API công khai `/v1` |
| `apps/runtime` | Chạy bot, lịch, workflow; `bridge/` là plugin gắn vào DeepSeek Harness |
| `apps/channels` | Telegram, Zalo, Slack, Lark, email, khung chat website |
| `apps/cli`, `apps/desktop` | CLI và app máy tính |
| `packages/db` | Schema, migration, mã hoá, truy vấn dùng chung |
| `packages/contracts` | Kiểu dữ liệu và hợp đồng API |
| `machines/hand` | Chương trình Go chạy trong máy tính của bot |
| `infra` | Image và bản cài máy chủ |

**Đặt mã ở đâu:** việc nằm trọn trong một lượt trả lời của bot thì ở `apps/runtime/bridge`. Việc giữa nhiều người, nhiều bot hoặc nhiều tin nhắn thì ở `api`, `runtime`, `db`. Không sửa mã của DeepSeek Harness.

## Quy tắc

- Tên biến, hàm, file, bảng, route: **tiếng Anh**. Giao diện, comment, thông báo lỗi: **tiếng Việt có dấu**.
- Mỗi pull request làm một việc, chỉ sửa chỗ cần sửa.
- Sửa lỗi thì kèm test tái hiện lỗi đó.
- Đổi giao diện thì kèm ảnh máy tính (1440px) và điện thoại (390px), nền sáng và nền tối.
- Chỉ gửi mã bạn có quyền gửi. Không chép mã từ dự án có giấy phép không tương thích (GPL, AGPL). Dùng AI hỗ trợ thì bạn vẫn chịu trách nhiệm về mã đó.

## Kiểm trước khi gửi

Test tự dựng Postgres bằng Docker. Chạy phần liên quan tới thay đổi, không cần chạy tất cả:

```bash
cd apps/api && npx vitest run test/<tên-tệp>.test.ts   # đổi apps/api thành gói bạn sửa
```

```bash
pnpm lint
pnpm check:ids
```

Trong mã có chỗ nhắc `docs/superpowers/…` hoặc `docs/design/…`: đó là tài liệu thiết kế nội bộ, không có trong repo này. Cần bối cảnh thì hỏi trong issue.
