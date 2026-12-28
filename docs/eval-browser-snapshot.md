# Eval đọc trang của bot (browser_snapshot)

> Mục lục mọi bài eval: [docs/eval.md](eval.md).

Đo bot làm việc trên trang có shadow DOM và iframe trước và sau GĐ 5F: đường cũ (`querySelectorAll`, `legacySnapshotJS`) và đường mới (cây accessibility qua CDP, `axsnap.go`). Đổi cách đọc trang trong `machines/hand` thì chạy lại và so với số đo gần nhất.

## Cách chạy

```bash
export DEEPSEEK_API_KEY=...   # chỉ qua biến môi trường, không ghi vào tệp
cd machines/hand && go test -tags eval -run TestEvalBrowserSnapshot -count=1 -v -timeout 30m .
```

Biến tuỳ chọn: `ARIS_EVAL_MODEL` (mặc định `deepseek-flash`), `ARIS_EVAL_BASE_URL` (mặc định `https://api.deepseek.com/v1`). Cần Chrome hoặc Chromium trên máy; trang phục vụ bằng `httptest` ở `127.0.0.1` và `localhost` (hai site để iframe khác nguồn thành iframe khác tiến trình).

Không chạy trong CI: tệp có build tag `eval`.

## Đo cái gì

- 8 trang cố định ở `machines/hand/testdata/pages/` (trang thường, shadow mở, shadow đóng, shadow lồng ba tầng, iframe cùng nguồn, iframe khác nguồn, iframe lồng hai tầng, nút trong shadow trong iframe). Mỗi trang một việc ("Bấm nút Lưu nháp", "Điền tên khách là An rồi bấm Đặt hàng"…); đạt khi tiêu đề trang đổi đúng.
- Model chỉ có hai tool `browser_snapshot`, `browser_act`, gọi thẳng `Snapshot`/`Act` của `machines/hand` (không qua runner), tối đa 8 lượt model mỗi trang, tắt suy luận.
- **Số bước** là số lần gọi tool; **token** là tổng `prompt_tokens` và `completion_tokens` của các lượt.
- "Cũ" chạy với `forceLegacy` (đúng đường dự phòng hiện còn trong mã); "mới" là đường mặc định.

## Kết quả

Điền sau mỗi lần đo (controller chạy ở Task 11 của plan GĐ 5F).

| Ngày | Model | Cách | Đạt | Tổng số bước | Token vào | Token ra | Ghi chú |
|---|---|---|---|---|---|---|---|
| 10/11/2026 | — | cũ, mới | — | — | — | — | Chưa đo: anh bỏ qua eval khi gộp GĐ 5F (10/11/2026), phiên làm không có `DEEPSEEK_API_KEY`. Chạy lại khi có key. |
