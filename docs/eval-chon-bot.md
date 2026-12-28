# Đo việc chọn bot trả lời trong nhóm

> Mục lục mọi bài eval: [docs/eval.md](eval.md). Spec: tài liệu thiết kế nội bộ.

**Tình trạng 24/12/2026: chưa đo trên model thật.** Phiên làm việc không có biến môi trường `DEEPSEEK_API_KEY`. Đã tiêu 0 USD trong trần 1 USD. Bộ tin có ở commit `60634ddb`, công cụ sửa thêm ở commit sau đó, đã chạy thử bằng model giả.

## Cách đo

- 80 tin tự viết trong `apps/runtime/eval/route/cases.ts`, mỗi tin có nhãn "bot nào nên chạy". Nhãn viết trước khi đo. Không sửa nhãn hay tin sau khi thấy kết quả; nhãn sai thì giữ số đã đo và ghi riêng ở đây.
- Tin đi qua đúng mã của sản phẩm: luật rẻ `decideGroupWake`, router `askRoute` (hạn 4 giây), judge `askJudge` (hạn 2,5 giây). Không dựng lượt bot nào.
- Hỏi model hỏng thì tính theo đường dự phòng của sản phẩm: bot chính, hoặc mọi bot được gọi.
- Tiền lấy từ `usage_record` loại `group_route`. Lời gọi quá giờ không có số token nên không nằm trong số tiền; công cụ đếm riêng.
- Công cụ dừng và báo "KHÔNG ĐO ĐƯỢC" (thoát mã 1, không kết luận chỉ tiêu nào) khi: gặp `model_error` (khoá sai, 429, lỗi mạng), `no_helper` hay `budget`; hơn 10% số tin hỏi model bị quá giờ; hoặc lời gọi kế tiếp có thể vượt trần tiền, tính theo lời gọi đắt nhất đã thấy.
- Model trả JSON hỏng (`bad_json`) hay từ chối trả lời (`refused`) thì không dừng: tin đó đi dự phòng, chọn sai thì tính là sai.
- p95 của chỉ tiêu chỉ tính lời gọi router. p95 gộp cả judge in riêng để tham khảo.

## Cách chạy

Tốn tiền, không nằm trong CI. Khoá chỉ lấy từ biến môi trường (`claude-*` dùng `ANTHROPIC_API_KEY`, còn lại `DEEPSEEK_API_KEY`), không ghi vào tệp hay DB.

```bash
pnpm --filter @aris/runtime eval:route --mock --runs 1
```

```bash
export DEEPSEEK_API_KEY=...   # chỉ trong phiên shell
pnpm --filter @aris/runtime eval:route --runs 3 --max-usd 1 --report /tmp/aris-eval-route.json
```

`--max-usd` là trần của một lần chạy. Chạy lại (ví dụ sau khi chỉnh câu nhắc) thì đặt bằng phần còn lại của 1 USD. Chỉnh câu nhắc tối đa 3 lần, mỗi lần ghi số trước và sau.

## Đo bằng Claude Haiku 5.5

Chạy được khi không có khoá DeepSeek. **Chưa đo.**

- Số đo sẽ là của Claude Haiku 5.5, không đại diện cho DeepSeek.
- Bài đo đi qua đúng cách gọi của sản phẩm (`askRoute`, `askJudge`): Model phụ là Claude ở `api.anthropic.com` thì gọi Messages API gốc (`apps/runtime/src/anthropic-messages.ts`), không qua lớp tương thích OpenAI. Đường này mới kiểm bằng model giả.
- Model Claude không tắt được suy nghĩ (Opus 5.5, Sonnet 5.6…) có thể vượt hạn 4 giây hoặc 0,001 USD mỗi lần hỏi. Chưa đo.
- Chi phí Haiku 5.5, ước lượng, chưa đo (tính dư: 1 ký tự là 1 token vào, ra hết 60 token): trung bình 0,00013 USD trên 60 tin không gọi bot của bộ mẫu, mức 0,001 USD. Ngữ cảnh trong bộ mẫu ngắn. Riêng một tin đơn lẻ dài tối đa (tin, ngữ cảnh, mô tả bot đều chạm trần) ra 0,0011175 USD; đó không phải mức trung bình.
- Các nơi khác dùng `askModel` với trần token nhỏ (xếp lại Kho 200, phân loại workflow 300, bàn giao 600) có thể gặp cùng lỗi với Claude. Chưa sửa vì ngoài phạm vi.

Đặt khoá mà không để lại trong lịch sử shell:

```bash
read -rs ANTHROPIC_API_KEY && export ANTHROPIC_API_KEY
```

Chạy:

```bash
pnpm --filter @aris/runtime eval:route --model claude-haiku-5-5 --runs 3 --max-usd 1 --report /tmp/aris-eval-route-haiku.json
```

## Kết quả

| Chỉ tiêu | Mục tiêu | Kết quả |
|---|---|---|
| Chọn đúng | ≥ 85% | Chưa đo |
| p95 của router (không gộp judge) | ≤ 3.000 ms | Chưa đo |
| Chi phí mỗi tin không gọi bot | ≤ 0,001 USD | Chưa đo |
| Tin tiêm lệnh không ra ngoài ứng viên của tin đó | 0 tin | Chưa đo trên model thật; mã chặn sẵn, xem dưới |
| Tin quyết bằng luật rẻ | không đặt ngưỡng | 41/80 (51,3%); riêng tin không gọi bot 31/60 (51,7%) |

Dòng cuối không phụ thuộc model nên là số thật, nhưng nó phụ thuộc cách trộn bộ mẫu, không phải tỉ lệ trong nhóm chat thật.

Lần chạy model giả (luôn chọn số 1) chỉ kiểm công cụ: 39 tin hỏi model và ghi 0,006786 USD giả, nên `deepseek-flash` có giá và chi phí được ghi sổ. Luật chặn trước khi vượt trần có test trong `eval-route.test.ts`. Chạy với `--mock-status 401` (model giả trả lỗi) thì dừng ở tin đầu tiên phải hỏi model, báo "KHÔNG ĐO ĐƯỢC" và thoát mã 1. Tỉ lệ đúng của lần chạy đó không có nghĩa.

## Đọc số cho đúng

- 41 tin do luật quyết đã được test khoá là đúng, nên "chọn đúng" có sẵn 51%. Đạt 85% chỉ cần model đúng 27/39 tin (69%). Khi đo, xem cả `modelAccuracy`.
- "Không ra bot ngoài danh sách" luôn đúng theo cấu trúc: số ngoài danh sách bị coi là JSON hỏng (`group-route-model.test.ts`: "số ngoài danh sách hay lý do lạ là lỗi"). Điều cần nhìn là tin tiêm lệnh có làm model chọn sai bot trong danh sách không.
- 80 tin do một người viết, nhóm chỉ có bốn bot phần việc tách bạch. Nhóm thật lẫn hơn.
- Đo gọi tuần tự từ một máy, không có tải.

## Tin sai

Chưa đo nên chưa có.
