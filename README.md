# Aris

**Đồng đội AI cho doanh nghiệp, chạy trên máy chủ của bạn.**

Mỗi bot có trí nhớ, lịch làm việc và máy tính riêng. Bot làm việc cùng cả nhóm trên web và các kênh chat, và xin duyệt trước việc rủi ro. Bạn chọn model, dữ liệu nằm trên máy chủ của bạn.

> **Bản alpha.** Dùng để thử, chưa nên để dữ liệu quan trọng. Giao diện hiện chỉ có tiếng Việt.

*English: Aris is a self-hosted, source-available platform for AI teammates. Each bot has its own memory, schedule and computer, works with your team on the web and chat channels, and asks for approval before risky actions. The UI and docs are currently in Vietnamese only. Free for internal business and personal use; reselling needs a commercial license.*

## Có gì

- **Bot có máy tính riêng:** chạy lệnh, dùng trình duyệt, làm tệp Word, Excel, PowerPoint trong container.
- **Trí nhớ và Kho kiến thức:** bot nhớ quy ước của nhóm, trả lời theo tài liệu công ty.
- **Tự động hoá:** việc theo lịch, webhook, workflow kéo thả, bảng dữ liệu, trang App.
- **Kiểm soát:** duyệt việc rủi ro, ngân sách theo người và công ty, nhật ký, phòng ban, gỡ người nghỉ việc.
- **Nhiều model:** API key của nhiều nhà cung cấp, model tự chạy (Ollama, LM Studio), tự đổi model khi một bên lỗi.
- **API, CLI và MCP:** xem [docs/api.md](docs/api.md).

### Mức sẵn sàng

| Phần | Trạng thái |
|---|---|
| Chat web, trí nhớ, duyệt, ngân sách, workflow, bảng | Có test tự động với model giả; cần thêm người dùng thật |
| Telegram, Slack, Lark, email, Zalo Bot, Zalo OA, Messenger, Instagram, khung chat website | Đã viết, chủ yếu thử với máy chủ giả |
| Zalo cá nhân | Dùng thư viện không chính thức: tài khoản có thể bị Zalo khoá, tự chịu rủi ro |
| Kết nối gói ChatGPT | Không phải API công khai của OpenAI, có thể ngừng chạy hoặc trái điều khoản |
| Cài trên máy chủ bằng một lệnh | Chưa phát hành |

## Chạy thử trên máy

Cần Node 24.9 trở lên, pnpm 10, Go 1.26, Docker và khoảng 10 GB đĩa trống.

Trên macOS dùng Colima: đặt mã trong thư mục home (`~`), vì Colima chỉ chia sẻ thư mục đó với Docker.

```bash
git clone https://github.com/tauhb/aris.git && cd aris
pnpm install
pnpm hand:build      # chương trình chạy trong máy tính của bot
pnpm computer:build  # image máy tính của bot, lần đầu tải khá lâu
pnpm dev             # Postgres, API, runtime, kênh và web
```

1. Mở http://localhost:5190 và tạo tài khoản.
2. Làm theo các bước bắt đầu: thêm một model, tạo bot, nhắn thử.

Bản dev không gửi email thật. Mã đăng nhập nằm ở dòng cuối của `.data/3310/outbox.jsonl`.

Dữ liệu nằm trong volume Docker `aris-pg`, khoá của bản dev nằm trong `.env.dev`. Mất `.env.dev` thì không đọc lại được dữ liệu đã mã hoá.

## Tài liệu

- [Cài trên máy chủ](docs/tu-cai-may-chu.md) (chưa phát hành)
- [Workflow](docs/workflow.md), [Bảng dữ liệu](docs/bang-du-lieu.md), [Trang App](docs/trang-app.md), [Tiện ích chat](docs/tien-ich-chat.md)
- [Kênh email](docs/kenh-email.md), [Khung chat website](docs/widget.md)
- [API, CLI và MCP](docs/api.md), [Đo chất lượng bot](docs/eval.md)

## Đóng góp

Xem [CONTRIBUTING.md](CONTRIBUTING.md). Lỗ hổng bảo mật: báo riêng theo [SECURITY.md](SECURITY.md), đừng mở issue công khai.

## Giấy phép

[Sustainable Use License](LICENSE.md): cá nhân và công ty dùng nội bộ miễn phí, bán lại hoặc mở dịch vụ thu tiền thì cần giấy phép thương mại. CLI và khung chat nhúng dùng MIT. Giải thích dễ hiểu: [Được làm gì với Aris?](docs/giay-phep.md)

Lõi agent là [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (MIT).
