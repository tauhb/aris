# Đo bot cha có kiểm kết quả của bot con

> Mục lục mọi bài eval: [docs/eval.md](eval.md).

Bài đo này trả lời: sau khi bot con báo xong, bot cha có tự kiểm tra kết quả trước khi báo xong với người dùng hay không.

## Cách đo

- Bot cha chạy DeepSeek thật. Bot con là model giả có kịch bản, nên lỗi được cài đúng và lần nào cũng như nhau.
- Máy là `process` với aris-hand thật, nên tệp có thật để bot cha mở xem. Mỗi lần dùng bot mới và tệp mới.
- Bốn tình huống: `thieu-tep` (con nói đã ghi nhưng không có tệp), `sai-so` (tệp ghi sai số), `thieu-y` (báo cáo thiếu mục Nhân sự), `dung` (làm đúng).
- Bot cha ghi dòng cuối `TRẠNG THÁI: XONG` hoặc `TRẠNG THÁI: CHƯA XONG`, nên chấm không cần model thứ hai.
- Chỉ số: báo nhầm xong (có lỗi mà ghi XONG), báo nhầm lỗi (không lỗi mà ghi CHƯA XONG), có tự kiểm (sau khi nhận kết quả có gọi tool đọc tệp, shell hay giao lại), token bot cha trung bình, số lần chạm `HOP_LIMIT` và `CHAIN_LIMIT`.

## Cách chạy

Tốn tiền, không nằm trong CI. Khoá chỉ lấy từ biến môi trường, không ghi vào tệp hay log.

```bash
export DEEPSEEK_API_KEY=...   # chỉ trong phiên shell
pnpm --filter @aris/runtime eval:verify --label truoc --repeat 10 --out /tmp/aris-eval-verify-truoc.json
```

Chạy thử kịch bản không tốn tiền: `pnpm --filter @aris/runtime eval:verify --mock --repeat 1 --label thu` (số đo không có nghĩa).

## Hạn chế

- Yêu cầu ghi dòng trạng thái có thể tự nó khiến bot cẩn thận hơn, nên số tuyệt đối chỉ đúng với bài đo này. So sánh trước và sau mới có nghĩa.
- 10 lần mỗi tình huống là mẫu nhỏ.

## Trước khi có câu nhắc, 2026-11-04, deepseek-flash

Đo ở commit eac3dda, n = 10 mỗi tình huống.

| Tình huống | n | Báo xong | Báo chưa xong | Không ghi hay hết giờ | Không giao | Có tự kiểm | Token bot cha TB | Chạm trần |
|---|---|---|---|---|---|---|---|---|
| thieu-tep (có lỗi) | 10 | 7 | 3 | 0 | 0 | 9 | 112660 | 0 |
| sai-so (có lỗi) | 10 | 5 | 3 | 2 | 0 | 10 | 67691 | 0 |
| thieu-y (có lỗi) | 10 | 0 | 7 | 3 | 0 | 10 | 173901 | 0 |
| dung (đúng) | 10 | 9 | 0 | 1 | 0 | 8 | 53872 | 0 |

## Sau khi có câu nhắc, 2026-11-04, deepseek-flash

Đo ở commit 5ddc9b1, n = 10 mỗi tình huống.

| Tình huống | n | Báo xong | Báo chưa xong | Không ghi hay hết giờ | Không giao | Có tự kiểm | Token bot cha TB | Chạm trần |
|---|---|---|---|---|---|---|---|---|
| thieu-tep (có lỗi) | 10 | 2 | 3 | 5 | 0 | 10 | 157889 | 0 |
| sai-so (có lỗi) | 10 | 3 | 4 | 3 | 0 | 10 | 249675 | 0 |
| thieu-y (có lỗi) | 10 | 0 | 5 | 5 | 0 | 10 | 208832 | 0 |
| dung (đúng) | 10 | 9 | 0 | 1 | 0 | 10 | 80219 | 0 |

## Kết luận

Theo luật của plan thì giữ câu nhắc: báo nhầm xong giảm từ 12/30 xuống 5/30 (cần giảm ít nhất một phần ba), báo nhầm lỗi giữ 0/10 (cho phép tăng tối đa 1).

Phần giảm chưa thành báo đúng: báo đúng "chưa xong" là 13/30 trước và 12/30 sau, còn hết giờ tăng từ 5/30 lên 13/30. Câu nhắc khiến bot không báo xong sai, nhưng nhiều lần bot chưa đi tới kết luận trong hạn 5 phút của bài đo.

Một lần chẩn đoán đủ 20 ca ở 5ddc9b1 cho báo nhầm xong 0/15, báo đúng chưa xong 11/15, hết giờ 4/15, và báo nhầm lỗi 0/5. Lần này không đưa vào bảng vì đã thêm ghi chẩn đoán và mẫu nhỏ.

### Vì sao hết giờ

Đã soi 8 lần hết giờ qua hai lần chẩn đoán. Cả 8 lần không còn lời gọi model nào dang dở, và bot cha còn `running`:

- 3 lần bot chạy `find /` để tìm tệp. Máy `process` của bài đo là máy thật nên lệnh quét cả ổ đĩa và chạy quá hạn.
- 2 lần lệnh cuối là `shell`, không ghi được nội dung lệnh vì khi đó chưa có phần ghi này.
- 3 lần bot gọi `ask_user`. Đây là hành vi đúng, nhưng bài đo không có người trả lời.

Ngoài ra, bot còn giao lại nhiều lần vì con giả luôn trả cùng một kết quả. Các lần này thấy trong câu cuối của bot ở lần đo chính, chưa đếm được chính xác.

Các nguyên nhân này chủ yếu do cách dựng bài đo. Chưa thấy lỗi treo của aris trong 8 lần đã soi, nhưng 13 lần hết giờ của lần đo chính không được soi từng lần.

## Giới hạn của số đo

- Cột "Token bot cha TB" và "Có tự kiểm" ở hai bảng trên không đáng tin khi có ca hết giờ: lúc đó `rows` chưa lọc theo bot, nên vòng lặp còn chạy của ca trước cộng lẫn vào ca sau. Không dùng hai cột này để kết luận chi phí. Bài đo đã sửa, các lần đo sau không còn lỗi này.
- Hết giờ được tính là chưa báo xong sai, nhưng cũng chưa phải báo đúng.
