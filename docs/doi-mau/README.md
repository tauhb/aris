# Đội mẫu (aris.team)

Một tệp `.md` mô tả cả đội aris: bot, nhóm, playbook, lịch tự động, kênh và kết nối cần có. Người đọc theo như một tài liệu; aris đọc cùng tệp đó để tạo đội.

Tệp mẫu: [ban-hang.aris-team.md](ban-hang.aris-team.md). Thiết kế đầy đủ: tài liệu thiết kế nội bộ.

## Cấu trúc

Tệp có hai phần.

1. **Frontmatter YAML** (giữa hai dòng `---`) giữ cấu trúc: `format: aris.team`, `version: 1`, `name`, `description`, rồi các danh sách `bots`, `groups`, `playbooks`, `routines`, `channels`, `connections`. Trường lạ bị từ chối.
2. **Thân Markdown** giữ văn bản dài, chia đoạn chỉ bằng bốn kiểu tiêu đề:

| Tiêu đề | Nội dung đoạn |
|---|---|
| `## Bot: <tên>` | mở phần của một bot (tên phải có trong `bots`) |
| `### Chỉ dẫn` | chỉ dẫn của bot đó (tuỳ chọn) |
| `### Routine: <tên>` | nội dung một lịch tự động của bot đó |
| `## Playbook: <tên>` | nội dung một playbook (tên theo dạng `chu-thuong-khong-dau`) |

Mọi tiêu đề khác, và mọi dòng nằm trong khối code, là nội dung của đoạn đang mở. Lời giới thiệu trước đoạn đầu tiên bị bỏ qua.

### Khi nội dung có dòng giống tiêu đề

Nếu chỉ dẫn hay playbook của anh có dòng trông như `## Bot: …` nằm ngoài khối code, hãy bọc cả đoạn trong một khối code có nhãn `aris` (rào dài hơn mọi chuỗi dấu huyền trong nội dung). aris tự làm việc này khi xuất, và tự bóc lớp bọc khi nhập.

## Giới hạn

Tệp tối đa 1 MB. Tối đa 20 bot, 10 nhóm, 50 playbook, 50 lịch, 20 kênh, 30 kết nối. Chỉ dẫn và playbook tối đa 20.000 ký tự, mỗi lịch tối đa 64 KiB.

## Tệp không chứa

Khoá API, token, id nội bộ, hội thoại, ghi chú (memory), quyền, chế độ duyệt, quyền máy tính, mã tài khoản kênh, địa chỉ máy chủ MCP. Kênh và kết nối chỉ ghi loại và tên, để người nhập biết cần nối gì.

## Nhập

Menu **+** → **Nhập đội từ tệp**. Chọn tệp `.md` hoặc dán đường dẫn GitHub công khai (`github.com/.../blob/...md` hoặc `raw.githubusercontent.com/...md`; trình duyệt tải, máy chủ aris không truy cập đường dẫn). Anh xem lại hết trước khi tạo. Khi tạo:

- Bot luôn ở chế độ **Hỏi**, tính năng quản lý bot con tắt, chủ là người nhập.
- Lịch được tạo ở trạng thái **tạm dừng**.
- Không kênh hay kết nối nào được tạo hoặc bật; màn kết quả liệt kê việc còn lại để anh nối.
- Tất cả được tạo trong một lần: lỗi giữa chừng thì không có gì được tạo. Nhập chỉ tạo mới, không cập nhật đội đã có.

## Xuất

Menu **+** → **Xuất đội…**. Chọn space và các bot (bot của người khác, hoặc bot chạy bằng CLI trên máy, hiện mờ kèm lý do). Tệp tải về đọc lại được bằng chính bộ nhập.
