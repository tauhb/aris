# API công khai, CLI `aris` và MCP

Tài liệu cho anh muốn điều khiển aris từ script, CI, Zapier, Claude Desktop, Claude Code hay Cursor. Ba cách dùng chung một khoá API và một API `/v1`:

- **API HTTP `/v1`**: gọi bằng `curl` hoặc bất kỳ ngôn ngữ nào.
- **CLI `aris`**: một tệp `aris.mjs`, cần Node 22 trở lên.
- **MCP `aris mcp`**: chạy qua stdio cho client MCP.

Địa chỉ dùng trong các ví dụ: `http://localhost:5190` (bản dev). Với bản thật, anh thay bằng địa chỉ aris của anh. Tài liệu OpenAPI nằm ở `GET /v1/openapi.json` (không cần khoá).

## 1. Khoá API

Tạo ở **Cài đặt → Khoá API**. Cần đăng nhập lại trong 5 phút trước khi tạo. Khoá hiện **một lần duy nhất** ngay sau khi tạo, kèm đoạn mẫu `curl`, Claude Desktop và CLI; aris chỉ lưu bản băm nên không xem lại được. Mất khoá thì thu hồi và tạo khoá mới.

Dạng khoá: `aris_<8 ký tự>_<43 ký tự>`. Phần `aris_<8 ký tự>` là tiền tố hiện trong danh sách để anh nhận ra khoá nào.

Mỗi khoá thuộc **một space** và là **của chính anh**: khoá làm được đúng những gì anh làm được trên web, chỉ ít hơn theo mức. Tài nguyên ở space khác trả 404, không phải 403.

### Ba mức

| Mức | Được làm |
|---|---|
| `read` | xem khoá của mình, bot, kênh, hội thoại, tin nhắn, tìm transcript, trạng thái lượt, việc |
| `run` | `read` cộng chạy bot, stream, chờ, ngắt lượt |
| `manage` | `run` cộng tạo và sửa bot, đổi bot mặc định của kênh, tạo và sửa việc, áp đội |

Mức không đủ thì trả 403 `forbidden`.

### Luôn bị cấm với khoá (mọi mức)

Không có endpoint và không có tool MCP cho các việc sau, kể cả khoá `manage`:

- duyệt hay trả lời thẻ duyệt, đổi chế độ duyệt (`approvalMode`), luật duyệt;
- xoá hay lưu trữ bất cứ thứ gì;
- cài đặt space hay org, thành viên, model của space, provider;
- bí mật, credential kênh, kết nối, memory;
- quản lý khoá API;
- máy tính và vòng đời máy tính;
- bật fleet (`fleetEnabled`).

Bot cần duyệt hay trả lời câu hỏi thì lượt chạy dừng ở trạng thái `needs_input` và anh xử lý trên web (mục 4).

### Hạn, thu hồi, khoá chết

- Hạn chọn lúc tạo: 30, 90 (mặc định), 365 ngày, hoặc không hạn.
- Mỗi người có tối đa **20** khoá còn hiệu lực trong một space.
- Thu hồi ở Cài đặt → Khoá API. Có hiệu lực ở lần gọi kế tiếp; lượt đang chạy vẫn chạy nốt.
- Khoá **chết ngay** khi người tạo rời space hay org. Aris kiểm lại ở mọi request, không lưu đệm.
- Admin space thấy mọi khoá trong space và thu hồi được.

## 2. Gọi API

```bash
export ARIS_URL=http://localhost:5190
export ARIS_API_KEY=aris_xxxxxxxx_...   # khoá anh vừa tạo
curl -s "$ARIS_URL/v1/me" -H "Authorization: Bearer $ARIS_API_KEY"
```

Kết quả: `{"key":{"prefix","name","level","expiresAt"},"space":{"id","name"},"user":{"id","name"}}`.

### Phong bì lỗi

Mọi lỗi của `/v1` có cùng một dạng, câu báo bằng tiếng Việt:

```json
{"error":{"code":"forbidden","message":"Khoá mức \"read\" không làm được việc này, cần mức \"run\"."}}
```

| Mã | HTTP | Khi nào |
|---|---|---|
| `bad_request` | 400 | thân hay tham số sai (câu báo nói rõ trường nào) |
| `unauthorized` | 401 | khoá thiếu, sai dạng, không có, hết hạn, thu hồi, hoặc người tạo đã rời space (luôn **cùng một câu**, không cho biết lý do) |
| `forbidden` | 403 | mức khoá không đủ |
| `not_found` | 404 | không có, hoặc thuộc space khác, hoặc không phải của anh |
| `conflict` | 409 | xung đột trạng thái |
| `bot_unsupported` | 409 | bot chạy bằng CLI trên máy (engine `agent`) không chạy qua API |
| `busy` | 409 | mở phiên mới khi bot đang chạy lượt |
| `team_partial` | 409 | áp đội: đội đã có một phần trong space |
| `model_unmatched` | 409 | áp đội: model trong tệp chưa khớp và space chưa có model thay |
| `too_large` | 413 | thân quá lớn |
| `rate_limited` | 429 | vượt giới hạn, kèm `Retry-After` (giây) |
| `internal` | 500 | lỗi server |

### Giới hạn tốc độ

| Giới hạn | Mức |
|---|---|
| Request | 600 mỗi phút mỗi khoá |
| Lượt chạy mới (`POST /v1/bots/:id/runs`) | 30 mỗi phút mỗi khoá |
| Stream SSE mở cùng lúc | 20 mỗi khoá |
| Khoá sai | 10 lần mỗi phút mỗi IP |

Vượt thì trả 429 kèm header `Retry-After`; CLI tự chờ rồi thử lại tối đa 3 lần. IP đã gửi khoá sai quá 10 lần trong một phút bị chặn **trước khi** kiểm khoá, nên khoá đúng gửi từ IP đó cũng nhận 429 cho tới hết phút. IP lấy từ socket; header `X-Forwarded-For` chỉ được tin (mục bên phải nhất) khi aris đứng sau proxy cùng máy (loopback). Bộ đếm nằm trong từng tiến trình API, chạy nhiều tiến trình thì mỗi tiến trình đếm riêng.

## 3. Endpoint

| Phương thức | Đường dẫn | Mức | Việc |
|---|---|---|---|
| GET | `/v1/me` | read | khoá, space và người đang dùng |
| GET | `/v1/openapi.json` | (không cần khoá) | tài liệu OpenAPI |
| GET | `/v1/bots` | read | bot trong space |
| GET | `/v1/bots/:id` | read | một bot, kèm chỉ dẫn |
| GET | `/v1/channels` | read | kênh của space |
| GET | `/v1/conversations` | read | hội thoại của chủ khoá |
| GET | `/v1/conversations/:id/messages` | read | tin nhắn theo trang |
| GET | `/v1/search` | read | tìm transcript |
| GET | `/v1/runs/:id` | read | trạng thái lượt, chờ tới khi xong |
| GET | `/v1/tasks` | read | việc của một bot |
| POST | `/v1/bots/:id/runs` | run | chạy một lượt |
| POST | `/v1/runs/:id/stop` | run | ngắt lượt |
| POST | `/v1/conversations/:id/new-session` | run | mở phiên mới cho hội thoại |
| GET | `/v1/conversations/:id/events` | run | SSE của hội thoại API |
| POST | `/v1/bots` | manage | tạo bot |
| PATCH | `/v1/bots/:id` | manage | sửa bot |
| PATCH | `/v1/channels/:id` | manage | đổi bot mặc định của kênh |
| POST | `/v1/tasks` | manage | tạo việc |
| PATCH | `/v1/tasks/:id` | manage | sửa việc, đánh dấu xong |
| POST | `/v1/teams/apply` | manage | áp đội từ tệp NC10 |

Chi tiết cần nhớ:

- `GET /v1/conversations` nhận `botId`, `kind` (`bot` hoặc `api`), `cursor`, `limit` (1 đến 100, mặc định 50). Chỉ hiện hội thoại của chủ khoá trong space của khoá.
- `GET /v1/conversations/:id/messages` trả mới nhất trước: `{context, messages:[{id,seq,role,text,runId,createdAt}], cursor}`; `cursor` là con trỏ trang kế (null khi hết). `limit` 1 đến 100.
- `GET /v1/search?q=...` (`q` dài 2 đến 200 ký tự; tuỳ chọn `botId`, `cursor`): giải mã tin nhắn từ mới tới cũ, không giới hạn số ngày, trả tối đa **50** kết quả. Mỗi yêu cầu quét khoảng **1 giây** (ít nhất 1.000 tin). Mỗi người (chủ khoá) chỉ có một lượt tìm chạy một lúc, tính chung với web: lượt mới làm lượt cũ dừng sớm và trả kèm `cursor`. `cursor` khác `null` nghĩa là còn tin cũ hơn chưa quét, kể cả khi `results` rỗng: gọi lại kèm `cursor` để tìm tiếp. `cursor` là chuỗi mờ (đừng tự dựng).
- `GET /v1/tasks?botId=...` (bắt buộc `botId`; tuỳ chọn `state=open|done`).

### Phiên (NC17)

Chat riêng với bot được chia thành phiên để ngữ cảnh không phình mãi. Bot tự sang phiên mới khi hội thoại nghỉ hơn 6 giờ hoặc lượt trước đã dùng từ 60% cửa sổ ngữ cảnh; phiên mới mang theo ghi chú bàn giao, memory và vẫn tìm được lịch sử cũ.

- `POST /v1/conversations/:id/new-session` (mức `run`, hội thoại `bot` hoặc `api` của chính anh): trả `{"ok":true}`; phiên mới mở ngay sau đó (vạch chia hiện trong `messages`). Hội thoại đang có lượt chạy thì `409 busy`.
- `GET /v1/conversations` và `GET /v1/conversations/:id/messages` có `context`: `{"usedTokens":82000,"window":131072,"sessionStartedAt":"…","level":"ok|warn|full"}` hoặc `null` khi phiên chưa có lượt nào. Vạch chia phiên là tin `role: "system"` với `text` dạng `Phiên mới · nghỉ hơn 6 giờ`.

### `POST /v1/bots/:id/runs`

```json
{ "input": "Báo giá đơn #4821", "conversationId": "…", "clientNonce": "…" }
```

- `input`: 1 đến 20.000 ký tự (bắt buộc).
- `conversationId`: bỏ trống thì aris tạo hội thoại API mới; có thì phải là hội thoại API của chính anh với đúng bot đó, để nói tiếp.
- `clientNonce`: chuỗi tối đa 64 ký tự chống gửi trùng khi thử lại. Gửi lại cùng `clientNonce` thì nhận lại đúng lượt cũ (cùng `runId`, cùng `conversationId`), dù có hay không có `conversationId`; không có thì aris tìm hội thoại API của anh với bot đó đã nhận nonce này trong **24 giờ** gần nhất. Quá 24 giờ mà không kèm `conversationId` thì tính là lượt mới. Bỏ trống thì aris tự sinh.
- Không có trường nào khác (thêm trường lạ bị 400).

Trả **202** `{ "runId", "conversationId", "status" }`. Với header `Accept: text/event-stream` thì trả SSE của chính lượt đó (mục 5).

Hội thoại API do aris tạo, chỉ chủ khoá đọc được (admin space và chủ bot cũng không đọc). Anh xem lại trên web ở trang bot, mục **Từ API**.

### `PATCH /v1/bots/:id` (mức manage)

Mọi trường đều tuỳ chọn, tối thiểu một trường:

```json
{
  "name": "Tín",
  "mascot": "…",
  "description": "Soạn báo giá",
  "instructions": "Chỉ dẫn của bot…",
  "thinking": "high",
  "model": { "credentialId": "…", "modelId": "…" }
}
```

`name` 1 đến 60 ký tự, `description` tối đa 200, `instructions` tối đa 20.000. **Không** nhận `approvalMode` và `fleetEnabled`. `POST /v1/bots` nhận `name` (bắt buộc), `mascot`, `description`, `instructions`, `model`; bot mới luôn ở chế độ **Hỏi**.

### `PATCH /v1/channels/:id`

Chỉ đổi được bot mặc định: `{ "defaultBotId": "…" }` (hoặc `null` để bỏ). Bot phải thuộc space của khoá.

### `POST /v1/tasks`, `PATCH /v1/tasks/:id`

```json
{ "botId": "…", "title": "Gọi lại khách Lan", "note": "Sau 15h" }
```

`title` tối đa **500** ký tự, `note` tối đa **2.000**. Sửa việc dùng cùng thân kèm `botId`, thêm `"state": "done"` (hoặc `"open"`); `note` đặt `null` để xoá.

### `POST /v1/teams/apply`

```json
{ "file": "<nội dung tệp .md của đội NC10>", "dryRun": true }
```

`file` tối đa 4 MB. `dryRun: true` chỉ xem trước: `{"result":"preview","preview":{…}}`. Không có `dryRun` thì tạo thật, kết quả:

- `{"result":"created","bots":[…],"groups":[…],"skippedRoutines":[…]}`: bot ở chế độ Hỏi, lịch tạm dừng, không tạo kênh hay kết nối.
- `{"result":"skipped","bots":[…]}`: cả đội đã có trong space, không làm gì.
- 409 `team_partial`: đội mới có một phần, không tự tạo thêm.
- 409 `model_unmatched`: model trong tệp chưa khớp và space chưa có model nào để thay.

## 4. Chạy bot và chờ kết quả

Hai cách:

1. **Gửi rồi chờ**: `POST /v1/bots/:id/runs` (202), sau đó hỏi `GET /v1/runs/:id?wait=60`. Có `wait` (1 đến 60 giây) thì aris giữ kết nối, trả ngay khi lượt xong hoặc cần người; hết giờ trả trạng thái hiện tại (vẫn 200, không phải lỗi), anh gọi lại.
2. **Stream**: gửi `Accept: text/event-stream` ngay ở `POST /v1/bots/:id/runs` (mục 5).

```bash
curl -s "$ARIS_URL/v1/bots/BOT_ID/runs" -H "Authorization: Bearer $ARIS_API_KEY" \
  -H 'Content-Type: application/json' -d '{"input":"Báo giá đơn #4821"}'
# {"runId":"run_…","conversationId":"thr_…","status":"queued"}
curl -s "$ARIS_URL/v1/runs/RUN_ID?wait=60" -H "Authorization: Bearer $ARIS_API_KEY"
```

`GET /v1/runs/:id` trả:

```json
{ "runId", "conversationId", "botId", "status", "output", "error", "waiting", "createdAt", "endedAt" }
```

| Trạng thái | Ý nghĩa |
|---|---|
| `queued` | đang xếp hàng |
| `running` | đang chạy |
| `needs_input` | bot **chờ người xử lý**, kèm `waiting: { kind, actionUrl }` |
| `completed` | xong, `output` là chữ cuối của bot |
| `failed` | hỏng, `error` nói lý do |
| `cancelled` | đã bị ngắt |

### `needs_input` và `waiting`

`waiting.kind`:

| `kind` | Bot đang chờ |
|---|---|
| `approval` | anh duyệt một thao tác |
| `question` | anh trả lời một câu hỏi |
| `secret` | anh nhập bí mật |
| `connect` | anh nối một kết nối |
| `other` | việc khác cần người |

`waiting.actionUrl` có dạng `<địa chỉ aris>/app/<botId>?api=<conversationId>`. Mở nó trên web sẽ vào trang bot, mục **Từ API**, đúng hội thoại đó, nơi thẻ duyệt và câu hỏi hiện ra để anh trả lời. Khoá API **không** duyệt thay anh. Anh xử lý xong thì lượt tiếp tục chạy; hỏi lại `GET /v1/runs/:id` để lấy kết quả.

### Chờ cả đội: `waitFor=team`

`GET /v1/runs/:id?wait=60&waitFor=team` chỉ coi là xong khi lượt xong **và** mọi việc bot đã nhờ đồng đội trong chuỗi đó có kết quả; trong lúc chờ đồng đội, trạng thái vẫn là `running`. Tuỳ chọn này **chỉ có ở `GET /v1/runs/:id`**; luồng SSE kết thúc ở sự kiện kết thúc của chính lượt đó, không chờ đồng đội.

### Ngắt lượt

`POST /v1/runs/:id/stop` trả `{"stopped":true}`. Lượt đã kết thúc rồi thì trả `{"stopped":false}` và **không** ngắt nhầm lượt mới hơn trong cùng hội thoại.

`GET /v1/runs/:id` và `POST /v1/runs/:id/stop` chỉ dùng được với lượt trong hội thoại API **của chính anh** (chủ khoá); lượt khác trả 404.

## 5. SSE

Hai nơi mở stream: `POST /v1/bots/:id/runs` với `Accept: text/event-stream` (stream của đúng lượt vừa gửi) và `GET /v1/conversations/:id/events` (cả hội thoại API, cần mức `run`). Mỗi khoá mở tối đa 20 stream cùng lúc.

```bash
curl -N "$ARIS_URL/v1/bots/BOT_ID/runs" -H "Authorization: Bearer $ARIS_API_KEY" \
  -H 'Content-Type: application/json' -H 'Accept: text/event-stream' \
  -d '{"input":"Báo giá đơn #4821"}'
```

```
id: 41
event: run.started
data: {"runId":"run_…"}

id: 42
event: message.delta
data: {"runId":"run_…","text":"Xin chào, "}

id: 47
event: run.completed
data: {"runId":"run_…","output":"Xin chào, đây là báo giá…"}
```

| Sự kiện | Dữ liệu |
|---|---|
| `run.started` | `{runId}` |
| `message.delta` | `{runId, text}`: một mẩu chữ của bot |
| `message.completed` | `{runId, messageId, text}`: một tin nhắn của bot đã hoàn chỉnh |
| `run.needs_input` | `{runId, kind, actionUrl}`: bot chờ người, xem mục 4 |
| `run.completed` | `{runId, output}`: kết thúc |
| `run.failed` | `{runId, error}`: kết thúc |
| `run.cancelled` | `{runId}`: kết thúc |

- `id:` là số thứ tự sự kiện trong hội thoại. Nối lại bằng header `Last-Event-ID` (hoặc `?after=` ở `GET /v1/conversations/:id/events`) để nhận tiếp từ đó.
- Stream của một lượt đóng sau sự kiện kết thúc (`run.completed`, `run.failed` hoặc `run.cancelled`) của chính lượt đó. Nối lại bằng `Last-Event-ID` đã quá sự kiện kết thúc thì aris gửi lại đúng sự kiện kết thúc rồi đóng.
- Dòng `: ping` mỗi 15 giây giữ kết nối; trình đọc SSE bỏ qua dòng này.
- Mỗi 60 giây aris kiểm lại khoá; khoá bị thu hồi hay người tạo rời space thì stream đóng.
- SSE chỉ phát chữ của bot, không phát gọi công cụ hay suy nghĩ nội bộ.

## 6. CLI `aris`

### Cài

- Từ aris: **Cài đặt → Khoá API → Tải aris.mjs**, hoặc `curl -O "$ARIS_URL/api/cli/aris.mjs"` (đường dẫn công khai). Cần Node 22 trở lên.
- Trong repo: `corepack pnpm cli:build` tạo `apps/cli/dist/aris.mjs`; `corepack pnpm aris <lệnh>` chạy tệp đó.

Chưa thử trên Windows.

### Đăng nhập và biến môi trường

```bash
node aris.mjs login --url http://localhost:5190   # dán khoá API rồi Enter (không hiện chữ)
```

Cấu hình lưu ở `~/.config/aris/config.json` (quyền 600). Hai biến môi trường thắng cấu hình đã lưu: `ARIS_URL` và `ARIS_API_KEY`. CLI **không có** cờ `--key`, để khoá không nằm trong lịch sử lệnh hay danh sách tiến trình.

### Lệnh

| Lệnh | Việc |
|---|---|
| `aris login --url <địa chỉ>` | lưu địa chỉ và khoá |
| `aris whoami` | khoá, space, người |
| `aris bots` | liệt kê bot (id và tên) |
| `aris run <bot> "<việc>" [--conversation ID] [--wait GIÂY] [--team] [--stream]` | giao việc rồi chờ; `<bot>` là tên hoặc id |
| `aris runs get <id>` | trạng thái một lượt |
| `aris runs stop <id>` | ngắt một lượt |
| `aris new-session <conversationId>` | mở phiên mới cho một hội thoại |
| `aris team apply <tệp.md> [--dry-run]` | áp đội từ tệp |
| `aris mcp` | chạy MCP server qua stdio |

Thêm `--json` ở lệnh nào cũng được để in JSON (với `--stream` mỗi dòng là một sự kiện). `--wait` mặc định 600 giây; `--wait 0` chỉ gửi rồi in `runId` và `conversationId`. `--team` chờ cả đội (như `waitFor=team`). `--stream` in chữ của bot ngay khi có. Khi bot chờ người, CLI in `actionUrl` ra stderr.

### Mã thoát

| Mã | Ý nghĩa |
|---|---|
| 0 | xong |
| 1 | lượt hỏng |
| 2 | sai cú pháp, thiếu tham số hay cấu hình, tệp đội không hợp lệ; các lỗi 4xx khác (404 không tìm thấy, 409 xung đột thường) |
| 3 | khoá sai, hết hạn, bị thu hồi, hoặc mức không đủ |
| 4 | hết giờ chờ khi bot đang chờ người (đã in `actionUrl`) |
| 5 | hết giờ chờ khi lượt còn xếp hàng hoặc đang chạy |
| 6 | lượt bị ngắt |
| 7 | áp đội: đội đã có một phần, hoặc model chưa khớp |
| 8 | lỗi mạng hoặc server; cũng là mã khi vẫn bị 429 giới hạn tốc độ sau 3 lần CLI tự thử lại |

### Ví dụ GitHub Actions

Anh lưu khoá ở **Settings → Secrets** của repo với tên `ARIS_API_KEY`:

```yaml
name: Báo cáo hằng ngày
on:
  schedule: [{ cron: '0 1 * * *' }]
jobs:
  bao-cao:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/setup-node@v4
        with: { node-version: 22 }
      - name: Tải CLI và giao việc
        env:
          ARIS_URL: https://aris.example.com
          ARIS_API_KEY: ${{ secrets.ARIS_API_KEY }}
        run: |
          curl -fsSL -o aris.mjs "$ARIS_URL/api/cli/aris.mjs"
          node aris.mjs run "Tín" "Tổng hợp đơn hàng hôm qua" --wait 900
```

Bước thất bại khi mã thoát khác 0 (ví dụ 4 nếu bot chờ anh duyệt, 5 nếu quá 900 giây).

## 7. MCP: `aris mcp`

MCP server chạy qua stdio. Mỗi tool gọi đúng một endpoint `/v1` bằng khoá của anh, và **chỉ đăng ký những tool hợp mức khoá** (khoá `read` không thấy tool chạy hay sửa).

### Cấu hình

**Claude Desktop** (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "aris": {
      "command": "node",
      "args": ["/đường/dẫn/aris.mjs", "mcp"],
      "env": { "ARIS_URL": "http://localhost:5190", "ARIS_API_KEY": "aris_xxxxxxxx_..." }
    }
  }
}
```

**Claude Code**:

```bash
claude mcp add aris --env ARIS_URL=http://localhost:5190 --env ARIS_API_KEY=aris_xxxxxxxx_... -- node /đường/dẫn/aris.mjs mcp
```

**Cursor** (`~/.cursor/mcp.json`) dùng đúng khối `mcpServers` như Claude Desktop.

Cũng có thể bỏ khối `env` nếu anh đã chạy `aris login` trên máy đó.

### Tool theo mức

| Mức | Tool |
|---|---|
| `read` | `whoami`, `list_bots`, `get_bot`, `list_channels`, `list_conversations`, `read_conversation`, `search_transcripts`, `get_run`, `list_tasks` |
| `run` | thêm `send_task`, `wait_run`, `stop_run`, `new_session` |
| `manage` | thêm `create_bot`, `update_bot`, `update_channel`, `create_task`, `update_task`, `apply_team` |

Lưu ý khi dùng:

- `send_task` trả `runId` và `conversationId`; gọi `wait_run` để chờ. Gửi lại `conversationId` để nói tiếp cùng hội thoại.
- `wait_run` chờ tối đa **50 giây** mỗi lần gọi vì client MCP thường hết giờ ở 60 giây. Lượt chưa xong thì gọi lại. `needs_input` nghĩa là bot chờ anh xử lý trên web (`actionUrl`).
- `apply_team` mặc định chỉ xem trước (`dryRun` là true); đặt `dryRun: false` để tạo thật.
- Kết quả dài hơn 20.000 ký tự bị cắt và nhắc `cursor` của trang sau (nếu có).

## 8. An toàn

- **Khoá là chính anh.** Ai cầm khoá làm được trong space đó đúng những gì khoá cho phép, nhân danh anh. Đặt khoá trong secrets hay biến môi trường, không dán vào chat hay commit vào git. Chọn mức thấp nhất đủ dùng và đặt hạn.
- **Chữ gửi qua API được coi như chính anh gõ.** Lượt chạy bằng API không bị đánh dấu "có thể nhiễm" như chữ lạ, nên bot có thể làm theo chữ đó như theo lời anh. Vì vậy **đừng đưa thẳng chữ của người lạ** (tin khách nhắn, nội dung email, bình luận) vào `input`. Cụ thể, lượt API được tính vào usage của chủ khoá, nhưng **không** được coi là chữ anh tự đọc ra để lưu memory, lưu skill, ôn memory, dùng công cụ fleet hay công cụ cần người trực tiếp.
- **Duyệt luôn ở trên web.** Thao tác cần duyệt, câu hỏi, bí mật, kết nối đều dừng ở `needs_input` cho anh xử lý trên web. Khoá không duyệt thay được.
- **Cho khách dùng kênh khách**, không phát khoá: kênh của NC4 (Telegram, Zalo, Messenger…) và widget của NC8 có cơ chế tách khách khỏi anh.
- Khoá không bao giờ nằm trong log, audit hay sự kiện. Nếu nghi lộ khoá, thu hồi ngay ở Cài đặt → Khoá API.
