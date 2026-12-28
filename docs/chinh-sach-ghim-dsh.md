# Chính sách ghim dsh

Cập nhật 04/11/2026.

## Đang ghim

`@deepseek-ai/dsh` **0.2.2-alpha.3**, là bản cao nhất lúc nâng. Ghim ở `apps/runtime/package.json` và `spikes/package.json`.

Đây là bản alpha. Thẻ `latest` trên npm trỏ tới `0.2.1-rc.5`, thuộc nhánh thấp hơn, nên đi theo `latest` là hạ bản.

## Quy tắc

1. **Ghim số chính xác**, không dùng `^`, `~` hay thẻ.
2. **Theo bản cao nhất của dsh**, xét theo số phiên bản chứ không theo thẻ npm.
3. **Không tự nâng.** Mỗi lần nâng đi hết checklist bên dưới, nhịp 2–4 tuần một lần, hoặc sớm hơn khi cần một bản sửa lỗi.
4. **Không hạ bản trên dữ liệu thật.** dsh mới có thể ghi bản ghi mà dsh cũ từ chối, nên hạ bản có thể làm phiên không mở được. Muốn quay lại thì khôi phục cả code lẫn dữ liệu đã sao lưu trước khi nâng.
5. **CI chỉ chạy bản đang ghim.** Bản định nâng được thử trong worktree tạm. Repo chưa có remote nên CI chưa từng chạy, các kết quả dưới đây đều chạy trên máy.

## Checklist nâng bản

Trước khi đổi bản ghim:

- [ ] Đọc ghi chú phát hành của mọi bản từ bản đang ghim tới bản định nâng, ghi lại thay đổi về session, compaction, subprocess và mặc định của tool.
- [ ] So ghi chú với các điểm chạm: `apps/runtime/src/profile.ts` (bundle, plugin bị tắt), `apps/runtime/bridge/`, `onlyBuiltDependencies` trong `package.json` gốc.
- [ ] Kiểm yêu cầu phiên bản Node.
- [ ] Thử trong worktree tạm: cài, `pnpm hand:build`, `tsc` và test của `apps/runtime`.

Khi đổi trên `main`:

- [ ] Dừng dev stack, đổi bản ghim ở cả hai `package.json`, cập nhật lockfile. Xem diff lockfile có gói lạ ngoài họ dsh không.
- [ ] Chạy `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm --filter @aris/e2e test`.
- [ ] Sao lưu dữ liệu nếu môi trường có dữ liệu thật.
- [ ] Bật lại stack, thử lượt thật với DeepSeek **trên một phiên có từ bản cũ**, gồm shell và subagent.
- [ ] Nếu sửa `machines/hand` thì dựng lại ảnh `aris-computer:dev`.
- [ ] Cập nhật mục "Đang ghim" và "Nhật ký nâng bản".

## Nhật ký nâng bản

### 04/11/2026: 0.2.2-alpha.2 lên 0.2.2-alpha.3

Đối chiếu ghi chú phát hành của alpha.3:

| Thay đổi trong alpha.3 | Ảnh hưởng tới aris |
|---|---|
| Phải gỡ `dsh-experimental-tool-worktree` khỏi `bundles` nếu đã bật | Không có, profile chỉ dùng `dsh-base` và `@aris/bridge` |
| Kiểm tra "đọc trước khi ghi" và chống thay đổi bên ngoài tắt mặc định | Không có, `tool-fs` đã tắt, bot ghi tệp qua tool riêng trên máy của bot |
| Có `apply_patch`, tắt mặc định | Không dùng |
| Đổi plugin trong SDK cần khởi động lại | Không đổi cách chạy: bridge đổi thì profile được cài lại trước khi runner khởi động |
| Nâng Cordis Core, Loader, Include; đổi entry và lưu trữ | Không thấy gãy trong test và lượt thật |

Kết quả:

- Test: db 114, contracts 8, runtime 621 và 9 bỏ qua, api 144, web 317, e2e 5. Lint và kiểm tra kiểu sạch.
- Lượt thật với DeepSeek trên phiên cũ của Aris: shell và subagent đều đúng.
- Lockfile: ngoài họ dsh chỉ thêm `rrule`.

Chưa kiểm:

- `spikes` đã đổi bản ghim nhưng chưa chạy lại `pnpm test:spike`.
- Chỉ đọc ghi chú phát hành, chưa đọc upgrade guide của dsh vì đường dẫn trong repo dsh trả 404.

Đã thử rồi bỏ `0.2.1-rc.5`: cài và kiểm tra kiểu qua, nhưng test hỏng hàng loạt do hết giờ ở `subagent-tools`, `bot-settings`, `approval-gate`, `fleet`. Lần thử dừng giữa chừng, chưa tìm nguyên nhân.

## Điều rút ra khi làm mức suy luận (04/11/2026)

- Lớp gọi model của dsh dùng pi-ai, và pi-ai tự đoán nhà cung cấp theo base URL. Bot đi qua gateway cục bộ nên pi-ai không nhận ra DeepSeek, phải khai `compat` trong `apps/runtime/src/profile.ts`. Khi nâng dsh, bản pi-ai đi kèm có thể đổi hành vi mà ghi chú phát hành của dsh không nhắc.
- Thay đổi về model phải thử bằng lượt thật có đổi mức và có gọi tool. Test với model giả không phát hiện DeepSeek từ chối vai `developer`.

## Hook chuỗi model dựa vào dsh và pi-ai (04/11/2026)

Hook `llm/stream` trong `apps/runtime/bridge/` (chuỗi model theo bot) dựa vào các hành vi dưới đây. Nâng dsh hoặc pi-ai phải kiểm lại từng điều, bằng `apps/runtime/test/model-chain.test.ts` và `model-chain.e2e.test.ts`:

- `next()` của waterfall `llm/stream` không nhận tham số và dùng lại đúng `options` ban đầu, gồm cả `signal`. Vì vậy hook gọi `llm.stream` với route, model và `AbortController` riêng cho từng ứng viên.
- `chainCalls.has(options)` chỉ đúng khi `llm.stream` chuyển nguyên đối tượng nó nhận được cho waterfall. Nếu dsh chép `options`, hook không nhận ra lời gọi của chính mình và gọi lại không có điểm dừng. Bài `model đầu chạy được` trong `model-chain.e2e.test.ts` kiểm đúng một lời gọi tới model.
- Lỗi của hãng đến như một chunk `finish` có `reason.kind: 'error'`, không phải exception. Chunk `usage` có thể đến trước nó.
- Replay state của adapter ghi model thật đã chạy, còn vòng lặp agent ghi model đầu. Hook sửa `source` theo replay state (`restoreSource`) để model dự phòng giữ chữ ký suy luận của chính nó.
- `llm-retry` mặc định thử lại 5 lần với `RATE_LIMIT`, `SERVER`, `TIMEOUT`, `TRANSPORT`, `EMPTY_RESPONSE`. Hết chuỗi hook đổi mã cuối thành `MODEL_CHAIN_EXHAUSTED` để dsh không chạy lại cả chuỗi. Đổi danh sách mã này là đổi hành vi hook.
- `compaction-basic` tự nén rồi chạy lại khi gặp `CONTEXT_WINDOW_EXCEEDED`. Hook không chuyển model ở mã này.
- `contentHasImage` của dsh-llm không import được từ bridge, vì profile runner chỉ cài `@aris/bridge`. `model-chain.js` có bản chép riêng, nâng dsh phải so lại.
- dsh nối tin ngữ cảnh runtime (`role: user`, `source.kind: runtime-context`) sau tin người dùng. `latestUserHasImage` lọc theo `source.kind: user`, đổi tên loại này là cảnh báo ảnh mất tác dụng.

