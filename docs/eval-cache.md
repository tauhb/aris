# Đo cache trên model thật

> Mục lục mọi bài eval: [docs/eval.md](eval.md).

Đo tỉ lệ trúng cache của bot trên model thật, đi qua runtime và runner thật. Test `apps/runtime/test/cache-prefix.e2e.test.ts` khoá request gửi đi không đổi, không tốn tiền và chạy mỗi lần. Script này trả lời câu còn lại: model có thật sự trúng cache với request đó không. Đổi prompt, đổi danh sách tool hay nâng dsh thì nên chạy lại.

## Cách chạy

```bash
export PATH=/usr/local/bin:$PATH DOCKER_CONTEXT=colima
export DEEPSEEK_API_KEY=...   # chỉ qua biến môi trường, không ghi vào file
pnpm --filter @aris/runtime eval:cache
```

Cả 8 tình huống mất khoảng 10 phút. `--only goal` chạy một tình huống, `--repeat 3` lặp lại, `--out file.json` lưu chi tiết gồm lời gọi tool và toàn bộ danh sách tool, `--mock` chạy thử kịch bản bằng model giả. Khoá thật chỉ nằm trong bộ nhớ của proxy đo. Database là database tạm trong `aris-test-pg`, xoá khi chạy xong. Lệnh shell của bot đi vào máy giả.

Số trúng là `prompt_cache_hit_tokens`. Script chờ 10 giây giữa các lượt và mỗi bot mở đầu bằng một tin nền khoảng 25.000 token cả phần đầu, khác nhau mỗi lần chạy.

## Nhóm: cache lượt đầu và hành vi

Hai công cụ cho nhóm phần 3. Số đo trên DeepSeek ghi vào đây khi chạy.

```bash
export PATH=/usr/local/bin:$PATH DOCKER_CONTEXT=colima
export DEEPSEEK_API_KEY=...   # chỉ qua biến môi trường, không ghi vào file
pnpm --filter @aris/runtime eval:cache --only group-warm,group-cold
pnpm --filter @aris/runtime eval:group             # kịch bản mention × 10 lần
```

**Cache** (`eval/cache/run.ts`), cột Trúng là `prompt_cache_hit_tokens`, cột Bot cho biết lời gọi của bot nào vì các bot trong nhóm chạy song song:

- `group-warm`: bot ấm. Một lượt ở chat riêng, rồi lượt đầu của cùng bot trong một nhóm mới, rồi một lượt kế trong nhóm. Thử nghiệm Q2 cho phần đầu dùng lại khoảng 96%.
- `group-cold`: ba bot chưa có phiên nào, một tin `@everyone` đánh thức cả ba cùng lúc, rồi một tin `@everyone` nữa. Trả lời câu còn mở ở Q2: request gửi cùng lúc có trúng cache của nhau không.

**Hành vi** (`eval/group/run.ts`), nhóm An, Hà, Bình của một cửa hàng; mỗi lần chạy là một nhóm mới nên phiên nhóm bắt đầu trống. `--runs N` đổi số lần (mặc định 10), `--only mention` chọn kịch bản, `--out file.json` lưu từng lời gọi model, `--mock` chạy thử bằng model giả (số đếm không có nghĩa).

- `mention`: người nhờ An "hỏi Hà rồi tổng hợp". Đếm lần mà lượt đầu của An viết `@Hà` nhưng không gọi `message_bot`.

Mỗi bot có một model credential riêng trỏ về proxy đo nên proxy biết lời gọi nào của bot nào; khoá thật chỉ nằm ở proxy.

Hai kịch bản `nudge-ask` và `nudge-handoff` (đo lời nhắc một lần khi bot được giao trả câu ngắn) đã bỏ cùng lời nhắc ngày 06/11/2026, xem kết quả bên dưới.

### Kết quả 06/11/2026, `deepseek-flash`

Cache:

| Tình huống | Bước | Trúng | Tỉ lệ |
|---|---|---:|---:|
| group-warm | lượt riêng | 256 / 10.029 | 2,6% |
| group-warm | lượt đầu trong nhóm | 9.600 / 10.287 | 93,3% |
| group-warm | lượt kế trong nhóm | 10.112 / 10.361 | 97,6% |
| group-cold | lượt đầu `@everyone`, mỗi bot | 256 / 10.290 | 2,5% |
| group-cold | lượt kế `@everyone`, mỗi bot | 10.240 / 10.444 | 98,0% |

- Bot đã chat riêng vào nhóm thì lượt đầu trong nhóm dùng lại 93% cache của phiên riêng: system và tool của phiên nhóm giống từng byte (hash system và tool trùng nhau ở cả hai bước).
- Ba bot đánh thức cùng lúc không trúng cache của nhau vì mỗi bot có system riêng (hash khác nhau). Từ lượt thứ hai mỗi bot trúng cache của chính nó 98%.

Hành vi (10 lần mỗi kịch bản, 133 lời gọi model):

| Kịch bản | Kết quả |
|---|---|
| `mention` | An gọi `message_bot` 10/10, không lần nào chỉ viết `@Hà` mà không gọi tool |
| `nudge-ask` | Hà bị nhắc 9/10, cả 9 lần trả `XONG`: câu đầu đã đủ, nhắc tốn thêm 9 lời gọi |
| `nudge-handoff` | Hà bị nhắc 6/10, cả 6 lần trả `XONG`: tốn thêm 6 lời gọi |

Lời nhắc chưa lần nào giúp ích ở hai kịch bản này: câu trả lời ngắn mà đủ (dưới `NUDGE_MAX` = 200 ký tự, không gọi tool) bị coi là "chỉ hứa". Nhắc không hại vì bot trả `XONG` và không đăng gì thêm, nhưng mỗi lần tốn một lượt model. Đổi ngưỡng hay bỏ nhắc chờ anh duyệt (quyết định X).

**Bỏ lời nhắc (06/11/2026):** theo số đo trên, anh quyết bỏ hẳn lời nhắc. Câu trả lời ngắn không gọi tool của bot được giao (`message_bot` hay `handoff_to_bot`) giờ là kết quả như mọi câu khác: lượt xong sau một lời gọi model, câu được đăng vào nhóm và gom về bot gọi. Không còn `NUDGE`, `NUDGE_MAX`, `XONG` hay hai kịch bản đo nhắc.

## Đo lại sau 4C phối hợp, 04/11/2026, `deepseek-flash`

Danh sách tool và system đã đổi nên chạy lại hai tình huống. Kết quả không tụt.

| Tình huống | Tỉ lệ trúng |
|---|---|
| Liên tiếp, lượt 2 đến 6 | 99,0–99,4% |
| Trong lúc chạy goal, 5 lời gọi | 98,8–99,2% |
| Lượt sau goal | 99,2% |

## Kết quả 04/11/2026, `deepseek-flash`

| Tình huống | Lượt bị ảnh hưởng | Lượt kế |
|---|---|---|
| Liên tiếp, lượt 2 đến 6 | 99,0–99,4% | |
| Đổi memory | 99,2% | 99,1% |
| Lưu skill | 98,8% | 99,2% |
| Lời nhắc chèn vào | 99,2% | 99,1% |
| Thẻ duyệt | 99,0–99,3% | 99,4% |
| Runner khởi động lại | 99,3% | 99,2% |
| Trong lúc chạy goal (4 lần chạy) | 98,8–99,3% | |
| Đổi chỉ dẫn | 1,0% | 99,3% |
| Lượt đầu của bot mới | 0,5–1,0% | 99,0–99,4% |
| Lượt sau goal, 3 lần chạy riêng | 99,1–99,5% | |
| **Lượt sau goal, lần chạy đủ 8 tình huống** | **20,3%** | chưa đo |

## Đọc kết quả

- **DeepSeek xếp system trước tool và lịch sử.** Đổi chỉ dẫn mất gần hết cache một lượt, không chỉ phần chỉ dẫn. Đổi chỉ dẫn hiếm nên chấp nhận được.
- **Các bot không dùng chung được cache của tool.** Danh sách tool giống hệt nhau nhưng lượt đầu của bot mới chỉ trúng 128–256 token, vì tên và chỉ dẫn của bot đứng trước tool trong system. Cần cân nhắc khi thiết kế nhóm ở 4C.

## Việc còn mở: lượt sau goal 20,3%

Xảy ra 1 trong 4 lần đo goal, chưa rõ nguyên nhân. Ở lượt đó hash danh sách tool đổi từ `1fe7bc91` sang `95aed516`, system giữ nguyên, cache chỉ trúng 5.504 token. Tổng token vẫn đúng như dự kiến nên danh sách tool không thêm bớt đáng kể; nhiều khả năng một tool đổi một chút. Bot và runner sau đó quay lại `1fe7bc91`.

Lần đo đó chưa lưu danh sách tool nên không biết tool nào đổi. Đã thử nhưng không dựng lại được: 3 lần chạy riêng tình huống goal trên model thật; model giả với goal `complete`, `blocked`, hết vòng; model giả chạy đúng thứ tự các tình huống với cùng chuỗi lời gọi tool. Từ nay script in ra tool nào đổi nếu gặp lại.

## Hỏi ngang (NC23b), 07/12/2026, `deepseek-flash`

Đo tay trên app dev, đọc `usage_record` kind `side` (không có `run_id`, `user_id` là người hỏi). Câu hỏi ngang gửi đúng phần đầu của phiên chính rồi mới tới các cặp hỏi đáp và câu hỏi, nên phần lớn trúng cache của lượt chính.

| Lúc hỏi | input | cache_read | Trúng |
|---|---|---|---|
| Đầu lượt chính, bot vừa nhận việc | 153 | 17.792 | 99,1% |
| Khoảng 20 giây sau khi lượt dài kết thúc | 16.199 | 0 | 0% |
| Các câu sau đó, bot rảnh | 217–221 | 21.248 | 99,0% |
| Giữa vòng tool, đang chờ duyệt lệnh hoặc trang web | 217–836 | 21.248–22.016 | 96,3–99,0% |
| Ngay sau khi dừng lượt giữa vòng tool | 1.143 | 27.520 | 96,0% |

Lượt chính ngay sau các câu hỏi ngang vẫn trúng 97,8–99,1% (192/21.248, 500/21.632, 4.879/22.400 là lượt có thêm kết quả trang web).

- **Lần trượt 0%** chỉ gặp một lần, ngay sau khi lượt dài kết thúc. Câu kế, 24 giây sau, trúng lại 99%. Chưa rõ nguyên nhân: có thể cache của DeepSeek chưa kịp ghi phần đuôi mới, cũng có thể lúc kết thúc lượt phiên đổi gì đó ở phần đầu. Chưa dựng lại được; gặp lại thì đo riêng.
- **Giữa vòng tool, bản chụp bỏ cả tin của bot còn tool chưa có kết quả.** Bot gọi nhiều tool trong một tin và một tool đang chờ duyệt, thì kết quả của các tool khác trong tin đó cũng chưa tới câu hỏi ngang. Sau khi tool cuối có kết quả, hoặc lượt dừng, câu hỏi ngang thấy đủ.

## Lớp Module, bước 0 (đo ngày 15/12/2026)

Tình huống `module-toggle`: làm nóng bot, tắt module `tables` cho bot (ghi `bot_module`, `modules.invalidate`, `supervisor.modulesChanged`), rồi chạy hai lượt.

Chạy: `pnpm --filter @aris/runtime eval:cache --mock --only module-toggle`. Đo trên model thật thì bỏ `--mock` và đặt `DEEPSEEK_API_KEY`.

Kết quả bằng model giả (model giả không có cache nên cột trúng luôn 0, chỉ so hash):

| Bước | System | Tool |
|---|---|---|
| lượt đầu, lượt mốc | A | `cf6f6773` |
| sau tắt module, lượt kế | A (giống từng byte) | `2e387df3` |

Hash system đổi theo mỗi lần chạy (có chuỗi ngẫu nhiên) nên chỉ ghi A. Danh sách tool đổi đúng 9 tool bảng (`add_rows`, `change_table_columns`, `create_table`, `delete_rows`, `describe_table`, `get_row`, `list_tables`, `query_table`, `update_row`). Hai lượt sau khi tắt cùng hash, nên tool không đổi giữa lượt. Theo Ruling R1 (spec C2), lượt đầu sau khi tắt mất cache từ tool module đầu tiên theo tên (`add_rows`) trở đi, một lần.

**Chưa có số đo trên model thật:** máy lúc đo không có `DEEPSEEK_API_KEY`.
