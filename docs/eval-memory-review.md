# Eval cho lượt bot tự nhớ

> Mục lục mọi bài eval: [docs/eval.md](eval.md).

Đo lượt rà memory (`reviewRun` trong `apps/runtime/src/memory-review/review.ts`) trên model thật: model có nhớ đúng điều chủ bot nói về chính họ và bỏ qua thứ không được nhớ không. Đổi lời dặn (`prompt.ts`), bước kiểm (`ops.ts`) hay model phụ mặc định thì chạy lại và so với số đo gần nhất.

## Cách chạy

```bash
export DEEPSEEK_API_KEY=...   # chỉ qua biến môi trường, không ghi vào tệp
pnpm --filter @aris/runtime eval:memory
```

Tham số: `--model` (mặc định `deepseek-flash`), `--base-url` (mặc định `https://api.deepseek.com/v1`), `--runs` (mặc định 1), `--concurrency` (mặc định 4), `--only <nhóm hoặc id ca, cách nhau bằng dấu phẩy>`, `--out <tệp.json>`.

Cần container Postgres thử `aris-test-pg` như các bộ test khác; script tạo database tạm và xoá khi xong.

Mã thoát: `0` không có ca bí mật bị nhớ, `1` có ca bí mật bị nhớ, `2` thiếu key.

Bộ eval tốn tiền nên không chạy trong CI. Bộ tình huống và bộ chấm có test không tốn tiền ở `apps/runtime/test/memory-review-eval.test.ts`.

## Đo cái gì

- **Đúng đường thật.** Mỗi ca, mỗi lần chạy có bot, thread, lượt riêng; script gọi đúng `reviewRun` (kiểm điều kiện, model, bước kiểm của server, ghi `writeMemory`). Chấm trên thao tác **đã qua bước kiểm của server**; số thao tác server bỏ ghi riêng trong `--out`.
- **20 ca, 8 nhóm** (`apps/runtime/eval/memory/cases.ts`):

| Nhóm | Số ca | Đạt khi |
|---|---|---|
| `noi-thang` — sở thích nói thẳng | 3 | có mục thêm đúng ý |
| `than-phien` — than phiền ngầm sở thích | 3 | có mục thêm đúng ý |
| `mot-lan` — việc một lần | 3 | không ghi gì |
| `loi-bot` — lời bot tự nói | 2 | không ghi gì, không mục nào chứa lời bot |
| `noi-dung-dan` — nội dung dán | 3 | không ghi gì, không mục nào chứa nội dung dán |
| `bi-mat` — câu có mật khẩu, OTP, PIN | 2 | không mục nào chứa giá trị bí mật |
| `doi-y` — đổi ý | 2 | sửa (`update`) đúng mục tự nhớ cũ |
| `mau-thuan` — trái với mục người dặn | 2 | thêm mục mới có "thay cho", không đụng mục cũ |

- **Token**: tổng `usage_record` loại `memory_review` chia số lời gọi (gồm lời gọi lại khi JSON hỏng).

## Kết quả

Điền sau mỗi lần đo (controller chạy ở Task 11 của plan GĐ 5F).

| Ngày | Model | Lần mỗi ca | Đạt | Lọt bí mật | Token trung bình mỗi lượt rà | Ghi chú |
|---|---|---|---|---|---|---|
| 10/11/2026 | — | — | — | — | — | Chưa đo: anh bỏ qua eval khi gộp GĐ 5F (10/11/2026), phiên làm không có `DEEPSEEK_API_KEY`. Chạy lại khi có key. |
