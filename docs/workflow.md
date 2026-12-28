# Workflow

Workflow là một quy trình nhiều bước dựng trên canvas: một sự kiện kích hoạt, rồi giao việc cho bot, rẽ nhánh, chờ người duyệt, chờ thời gian hay chờ phản hồi, ghi bảng, gửi tin. Mỗi lần chạy có lịch sử từng bước, chạy lại được từ bước lỗi, chạy thử được từng bước với dữ liệu ghim.

## Workflow khác routine thế nào

- **Routine**: một lời giao cho một bot, chạy theo lịch, webhook hay dòng bảng mới. Không có bước, không có nhánh.
- **Workflow:** nhiều bước, mỗi bước một việc (giao bot, rẽ nhánh, chờ, ghi bảng, gửi tin). Một lần chạy đi một đường trên đồ, nhánh được gặp lại, không có vòng (mỗi cổng ra nối tối đa một bước). Từ NC25a, việc lặp, gọi workflow khác và chạy song song đi qua **lần chạy con** (mục "Workflow con, Lặp, Song song"), mỗi con vẫn đi một đường.
- Kích hoạt lịch, webhook, dòng bảng đi qua một **routine ẩn** (`kind = 'workflow'`): không hiện trong danh sách routine, không tính vào giới hạn 50 routine mỗi bot. Việc giao bot thì vào luồng riêng của người chạy với bot, như routine, không tạo agent tạm.
- Workflow là hệ con riêng: bảng riêng, bộ chạy riêng, dữ liệu chạy mã hoá bằng khoá của space.

## Kích hoạt

Mỗi workflow có đúng một bước kích hoạt.

| Kiểu | Cách chạy |
|---|---|
| Thủ công | Nút **Chạy** ở thanh canvas, hộp nhập theo các trường đã khai. Cần đã xuất bản. Người bấm là người chạy |
| Lịch | Routine ẩn. Lượt lỡ được gộp vào một lần chạy, `input.missedCount` |
| Webhook | `POST /hooks/routines/<id>` kèm header `x-aris-key`, thân tối đa 64 KB thành `input.body`. Khoá chỉ hiện một lần, xoay được trên canvas |
| Dòng trong bảng | Routine ẩn. **Chạy khi** dòng mới, dòng sửa (NC25b) hoặc cả hai. Đầu vào `{table, rowId, values, event, changed, before}`. Dòng do workflow thêm không kích hoạt lại chính nó. Trang bảng có mục **Tạo workflow khi có dòng mới** trong menu ⋯. Xem "Dòng sửa" bên dưới |
| Tin kênh | Chạy song song, bot của kênh vẫn trả lời như cũ. Xem bên dưới |
| Biểu mẫu | Trang công khai `/f/<mã>`. Xem "Biểu mẫu công khai" |
| Được gọi | Không tự chạy. Workflow khác gọi (NC25a), bot gọi trong chat và trang App gọi (NC25b). Xem "Bot và trang App gọi workflow" |

**Tin kênh.**
- Chọn kênh, tuỳ chọn một phòng, cách khớp (mọi tin, từ khoá, biểu thức) và "chỉ tin của khách" (mặc định bật). Đầu vào là `{channel, conversation, from, text, at}`.
- Chat riêng của kênh Thành viên không kích hoạt. Người lạ chưa được bot nhận vẫn kích hoạt; khách bị chặn và nhóm chờ duyệt thì không. Tin lấy bù cũ, tin của bot ngoài hay tin tự động không kích hoạt. Sự kiện quá 1 giờ chưa phát thì bị bỏ để workflow không trả lời tin cũ.
- Tối đa 60 lần kích hoạt mỗi giờ mỗi workflow. Biểu thức do người dùng đặt chạy có hạn giờ nên một biểu thức xấu không khoá được dịch vụ kênh.
- Người chạy phải còn là chủ kênh hoặc thành viên kênh (người "trực" kênh). Bật, xuất bản, gửi tin vào kênh và mỗi lần phát sự kiện đều kiểm lại điều này.

**Dòng sửa (NC25b).**
- Kích hoạt "Dòng trong bảng" có ô **Chạy khi** (Dòng mới, Sửa dòng, Cả hai; mặc định Dòng mới) và nhóm **Theo dõi cột** (bỏ trống là mọi cột). Theo dõi cột chỉ áp cho dòng sửa; ở "Cả hai" dòng mới luôn chạy.
- Chỉ cột **đổi thật** mới tính. Bảng không có workflow hay routine nào nghe dòng sửa thì không ghi sự kiện. Sửa ô, sửa ở khung dòng, bot hay workflow sửa dòng, kéo thẻ kanban sang nhóm khác: có bắn. Nhập CSV, khôi phục dòng, xoá dòng, kéo đổi vị trí: không.
- **Gộp 10 giây từ lần sửa đầu** (không trượt): mọi lần sửa một dòng trong 10 giây thành một sự kiện, lấy giá trị mới nhất; sửa qua lại về giá trị cũ thì bỏ. Bộ giao quét mỗi 15 giây nên lần chạy bắt đầu chừng 10–25 giây sau lần sửa đầu.
- Đầu vào thêm `event` (`created`/`updated`), `changed` (mã cột đã đổi) và `before.cols.<mã cột>` (giá trị cũ của cột đã đổi, giá trị hiện tại của cột khác; chữ cắt 1000 ký tự). Giá trị cũ niêm bằng khoá của space khi chờ giao. Bộ lọc xét giá trị mới. Lần chạy nhiễm, như dòng mới.
- Cột theo dõi bị xoá hết: không chạy, lịch sử routine ẩn ghi lượt bỏ qua "Các cột theo dõi đã bị xoá, hãy chọn lại cột theo dõi" (tối đa một lần mỗi giờ), form cũng cảnh báo.
- Trần **60 lần mỗi giờ mỗi workflow** (routine ẩn) tính chung dòng mới và dòng sửa, cùng với trần 200 lần chạy mỗi giờ của workflow.
- Sự kiện gộp giữ chuỗi sâu nhất trong các lần sửa (mục "Chặn vòng vô tận"). Hệ quả: xem "Giới hạn biết trước (NC25b)".

## Bot và trang App gọi workflow (NC25b)

Cả hai chỉ gọi được workflow có kích hoạt **Được gọi**, đã xuất bản, đang bật, chưa lưu trữ. Không nơi gọi nào chọn được người chạy: máy chủ quyết.

**Ai được gọi** (form kích hoạt Được gọi, màn 6): "Workflow khác được gọi" (bật/tắt), danh sách **bot được gọi**, mỗi bot có ô **Tự gọi, không cần thẻ**, và khối **Trang App** (các trang đã gắn, ô "Cho trang đọc kết quả"). Danh sách này nằm ngoài đồ: không vào tệp xuất, bot dựng nháp không đặt được. Chỉ thành viên space sửa; chỉ thêm bot cùng space; người không điều khiển một bot thì không thêm bot đó hay bật Tự gọi cho nó (vẫn gỡ được). Bot bị xoá thì tự rơi khỏi danh sách. Audit `workflows.callers`.

**Bot gọi trong chat.**
- Tool `run_workflow(workflow, inputs)` (workflow là mã hoặc tên, `inputs` theo mã trường) và `workflow_run_status(id)`. `list_workflows` đánh dấu `callable` cho cái bot này gọi được. Workflow tắt, không Được gọi, khác space hay bot không có trong danh sách đều trả cùng "không tìm thấy".
- Được gọi từ: lượt người nhắn trong chat riêng, lượt API, và lịch có người (routine thường, `routinePerson`). Không gọi được từ: kênh khách, phòng Thành viên, phiên nhóm, lượt Theo dõi, phiên chạy thử, agent con, lượt do workflow giao hay do bot khác nhắn.
- Chạy dưới **người của lượt** (phải còn là thành viên space): kết nối riêng là của người đó, `triggered_by` cũng là người đó, nguồn lần chạy ghi "Bot gọi".
- **Thẻ duyệt "Chạy quy trình"** cho mỗi lời gọi: tên và bản, "Chạy dưới tên …", giá trị từng trường, mọi thao tác ghi qua kết nối (của ai, ở bước nào, tham số mẫu), các bước gửi thư bằng Gmail của người chạy, và số thao tác khác (ghi bảng, gửi tin, giao bot). Chỉ chính người của lượt duyệt được (chủ bot hay quản trị không duyệt thay); không có "Luôn cho phép"; thẻ chỉ dùng một lần. Duyệt thẻ là đồng ý cho các thao tác ghi đó của lần chạy này, lưu thành đồng ý riêng của người đó với workflow (không dùng chung đồng ý của người bật). Xuất bản bản mới giữa lúc thẻ chờ thì lời gọi báo phải duyệt lại.
- **Tự gọi** (không thẻ) chỉ khi đủ cả: thành viên điều khiển được bot đó (chủ bot, chủ hay quản trị space) bật Tự gọi cho bot; lượt chưa nhiễm; người của lượt đã đồng ý sẵn mọi thao tác ghi của cây; space không đặt mức tối thiểu "Hỏi"; cây không có bước gửi thư hay chờ thư bằng Gmail của người chạy. Lịch có người luôn cần Tự gọi; thiếu điều kiện thì bị từ chối, không hiện thẻ. Space đặt mức tối thiểu "Tự động" thì Tự gọi cũng bỏ qua bước máy xét, như luật "Luôn cho phép". Tự gọi chỉ bỏ thẻ của lời gọi; bước Chờ duyệt trong workflow vẫn gửi thẻ tới người duyệt của workflow, bot không duyệt thay.
- Tool chờ tối đa 60 giây: xong thì trả `output` của Trả kết quả, bọc `<external_data source="workflow">` (là dữ liệu, không phải lệnh) và lượt bị đánh nhiễm; dừng ở bước chờ người hay giờ thì trả ngay `waiting`. Lời lỗi chỉ có mã bước. Lượt chat nhiễm thì lần chạy nhiễm. Gọi lặp cùng mã lời gọi trả lại đúng lần chạy đã có.
- Chat hiện **thẻ kết quả** của lần chạy (đang chạy, đang chờ, đã chạy xong, báo lỗi, đã huỷ) kèm link "Xem lần chạy"; khi xong thẻ tự đổi trạng thái, không mở lượt bot mới. Thẻ chỉ có tên và trạng thái, không có kết quả hay giá trị.

**Trang App gọi.**
- Chủ trang (người điều khiển bot của trang) gắn quy trình ở tab **Quy trình** của trang App (`/app/app-pages/<id>/workflows`), mỗi quy trình một mã ngắn gợi ý từ tên. Bot không tự gắn. Audit `workflows.app_link`, `workflows.app_unlink`.
- Trang dùng thư viện `/a-lib/1/aris-app.js`: `aris.runWorkflow('gui-bao-gia', {…})` gửi `postMessage` lên khung Aris. CSP của trang không đổi (`connect-src 'none'`). Chỉ chạy được khi người đã đăng nhập xem trang trong Aris (khung `/app-preview/`); link công khai, trang nhúng, ảnh nhỏ và bản cũ của trang không gọi được.
- Khung chỉ nhận tin từ đúng iframe của trang (gốc `null`), đúng dạng (≤ 16 KB, không trường lạ), đúng bản mới nhất hoặc bản ghim. Mỗi lần gọi hiện **hộp xác nhận của Aris** ngoài iframe (màn 7): tên quy trình, tên trang, giá trị sẽ gửi (chữ thuần, giá trị thô), "Chạy dưới tên … (người bật)". Focus đầu ở "Không chạy"; nút Chạy khoá 0,5 giây; một hộp một lúc, cách nhau ít nhất 2 giây; từ chối 3 lần liền thì tắt gọi tới khi tải lại trang. Không dựa vào việc người vừa bấm trong iframe: hộp là hàng rào.
- API `apps.runWorkflow` kiểm: phiên đăng nhập, CSRF (xem "Vận hành"), người bấm là thành viên space, trang và bản, mã đã gắn, workflow đang bật và còn người bật, trần **10 lần mỗi phút mỗi người, 60 lần mỗi giờ mỗi trang**. Mã chống trùng theo người và lời gọi nên bấm hai lần không chạy hai lần.
- Chạy dưới **người bật workflow**, ghi người bấm vào `triggered_by`, nguồn lần chạy ghi "Trang App gọi", lần chạy **luôn nhiễm**. Đồng ý là đồng ý của người bật; thao tác ghi qua kết nối trong lần chạy nhiễm vẫn cần Chờ duyệt đứng trước như mọi lần chạy nhiễm.
- Trang nhận `{status, runId}`; nhận thêm `output` của Trả kết quả chỉ khi workflow bật **Cho trang đọc kết quả** (mặc định tắt) và lần chạy xong trong 30 giây. Lỗi chỉ là mã (`TU_CHOI`, `DA_TAT`, `HET_GIO`, `DAU_VAO_SAI`, `QUA_TRAN`, `CAN_DANG_NHAP`…), không có lời chi tiết. Chỉ người bật hoặc quản trị space bật được "Cho trang đọc kết quả", ai trong space cũng tắt được; xuất bản hay bật lại làm đổi người bật thì ô này tự tắt. Lưu ý: trang App chạy trong sandbox nhưng vẫn tự điều hướng khung của nó tới địa chỉ ngoài được (kèm dữ liệu trong URL), nên kết quả trang đọc được (như dữ liệu bảng trang đã đọc từ NC18) có thể bị trang gửi ra ngoài; chỉ bật ô này cho trang mình tin. Mã nguồn chưa chặn được việc này: tài liệu web Aris (SPA) do proxy của máy chủ thật phục vụ, không nằm trong repo, và khung xem trước widget lấy origin từ `ARIS_CHANNELS_PUBLIC_URL` lúc chạy. Máy chủ thật nên đặt cho tài liệu web header `Content-Security-Policy: frame-src 'self' <origin của ARIS_CHANNELS_PUBLIC_URL>` (khung Aris nhúng chỉ có xem trước trang App `/app-preview/` cùng origin và xem trước widget); đặt rồi thì trang App không điều hướng khung ra ngoài được.
- Người bật workflow chưa có cách chặn riêng một trang App gắn workflow của mình (lần chạy mang tên họ), ngoài việc tắt workflow; ô "Trang App được gọi" để đợt sau.

## Email tới (NC25b)

Kích hoạt `trigger.email` (spec mục 14): mỗi thư tới Gmail **của người bật** khớp bộ lọc thì chạy một lần. **Phần đọc Gmail chưa kiểm với máy chủ Gmail thật** (tên công cụ, dạng kết quả tìm và thư); chờ cửa kiểm tay Task 7 với một hộp thư thử. Test và e2e chỉ dùng Gmail giả.

- **Form** (màn 8): Hộp thư (chữ "Gmail của người bật", không sửa được), **Người gửi chứa**, **Tiêu đề chứa**, **Nhãn**; cần ít nhất một điều kiện. Bật workflow cần người bật đã nối Gmail (như Chờ email trả lời).
- **Bộ lọc được làm sạch** (`cleanMailTerm` ở contracts, dùng chung cho form, kiểm đồ và runtime): bỏ ký tự vô hình và định dạng (ZWSP, U+2060, gạch nối mềm, LRM/RLM, BOM), ký tự điều khiển (C0, C1, NEL), từ không có chữ hay số, ngoặc kép, ngoặc, gạch chéo, `:`, `OR`/`AND`, `|`, dấu `-+~` đầu từ. Ô đã điền mà làm sạch ra rỗng (ví dụ Nhãn chỉ có `()`) thì form và xuất bản báo lỗi; runtime gặp đồ như vậy (lưu thẳng, bỏ qua kiểm đồ) thì không quét, để bộ lọc không thành "mọi thư".
- **Từ lúc nào:** API đặt `workflow.mail_since` khi bật, khi xuất bản làm đổi người bật, khi chuyển kích hoạt sang Email tới. Không đọc thư đến trước mốc đó. Runtime giữ con trỏ riêng (`workflow_mail_cursor`, chỉ runtime ghi); mốc đổi thì con trỏ đặt lại từ mốc mới.
- **Quét** mỗi 5 phút (`ARIS_WORKFLOW_MAIL_MS` đổi được, dùng cho e2e): câu tìm `from:"…" subject:"…" label:"…" after:<giây>` (thêm `before:` khi thu hẹp cửa sổ), rồi đọc từng thư và **kiểm lại bằng mã** người gửi, tiêu đề (chứa, không phân biệt hoa thường) và nhãn (thư phải có danh sách nhãn và có nhãn trùng; máy chủ không trả nhãn của thư thì thư **không khớp**, để câu tìm lờ `label:` không làm mọi thư chạy; chờ Task 7 kiểm máy chủ có trả nhãn không). Thư cũ nhất chạy trước.
- **Bỏ qua:** thư của chính người bật; thư tự động (`mailer-daemon`, `postmaster`, `Auto-Submitted` khác `no`, `X-Autoreply` hay `X-Autorespond` có giá trị, `X-Auto-Response-Suppress: All` hoặc `AutoReply`, `Precedence: bulk/junk/list/auto_reply`, `Content-Type: multipart/report`; luật dùng chung với kênh Email, ở `packages/contracts/src/mail-auto.ts`; lưu ý thư có `Precedence: list` như Google Groups hay danh sách gửi thư nay bị bỏ qua); chính thư do workflow gửi: mã thư Gmail mà Chờ email trả lời hay Gửi tin ghi vào `workflow_mail_sent`, hoặc Message-ID của thư gửi qua email hệ thống, so **trên toàn tổ chức** theo mã thư (cả hai đường như nhau; mã thư Gmail khác nhau theo hộp thư nên thực tế chỉ bắt được thư ở chính hộp đã gửi, chờ Task 7 xem công cụ gửi có trả Message-ID không); thư trong **luồng** mà một bước Chờ email trả lời **còn đang đợi** (so đúng dòng bước đợi luồng đó, Chạy lại bước thì trỏ sang dòng mới; luồng của một bước Chờ email đã xong trong cùng lần chạy thì không bỏ); thư không xác định được ngày (cả kết quả tìm lẫn thư đọc về). Thư bị bỏ cũng ghi "đã xử lý" để không đọc lại; thư không có ngày không làm tiến mốc.
- **Trả lời thư do workflow gửi** (trong luồng do Gửi tin gửi, luồng của Chờ email trả lời đã xong, hoặc In-Reply-To/References trỏ tới thư gửi qua email hệ thống) **vẫn kích hoạt**, nhưng lần chạy nối chuỗi của lần chạy đã gửi: workflow gửi thư rồi tự nhận trả lời của chính nó thì bị chặn vòng ("Bị chặn" ở lịch sử), chuỗi qua nhiều workflow chịu các trần chuỗi như mọi chuỗi. **Phạm vi chặn vòng:** chỉ trả lời trong luồng ở **chính hộp Gmail đã gửi**, và trả lời thư gửi qua email hệ thống. Vòng qua **hai hộp Gmail khác nhau** (A dùng Gmail người này gửi tới người kia, B dùng Gmail người kia gửi lại) không mang chuỗi, vì mã thư và mã luồng khác nhau theo hộp thư; vòng như vậy chỉ dừng nhờ trần 60 lần chạy mỗi giờ mỗi workflow.
- **Thư gửi qua email hệ thống** (Gửi tin khi người chạy không có Gmail) mang Message-ID do Aris đặt (`<wf-…@aris.workflow>`, đặt vào header thư thật qua nodemailer; outbox dev ghi kèm `messageId`) và được ghi lại, để thư đó về hộp người bật thì không tự kích hoạt lại. Nhận ra qua Message-ID cần công cụ đọc thư trả header (Task 7 kiểm); chốt thêm: thư có địa chỉ người gửi trùng địa chỉ gửi của email hệ thống (`ARIS_MAIL_FROM`) luôn bị bỏ.
- **Trần:** mỗi lượt đọc tối đa 20 thư, 60 lần chạy mỗi giờ mỗi workflow (đếm theo lúc tạo lần chạy); thư còn lại chờ lượt sau. **Mỗi người gửi tối đa 5 lần chạy mỗi giờ trên mỗi workflow** (đếm trong giao dịch tạo lần chạy, theo băm địa chỉ người gửi ở `workflow_mail_seen.sender`): thư vượt trần tính là đã xử lý, không chạy, không đọc lại. Trần này chặn vòng với máy trả lời tự động không có header và mở luồng mới. Gmail trả thư mới nhất trước, tối đa 100 mỗi lần tìm: trang đầy thì thu hẹp cửa sổ thời gian (chia đôi) tới khi có trọn nhóm thư cũ nhất, nên nhiều thư (hơn 500) cũng không thư nào bị bỏ qua; mốc chỉ tiến tới thư đã xử lý. Hơn 100 thư trong cùng một giây thì có thể sót. Hết 40 lần tìm mà chưa thu hẹp xong thì lượt quét tính là lỗi (ghi cảnh báo, giữ mốc, lùi như lỗi khác), không coi như không có thư.
- **Chống trùng:** gọi Gmail nằm ngoài giao dịch; ghi "đã xử lý" (`workflow_mail_seen`) trong cùng giao dịch tạo lần chạy, nên hai lượt quét cùng thấy một thư chỉ chạy một lần. Trong giao dịch đó kiểm lại người bật (vừa đổi hay rời space thì không chạy dưới người cũ).
- **Đầu vào lần chạy:** `from`, `subject`, `text` (tối đa 32 KB, cắt đúng UTF-8), `at`, `attachments` (chỉ tên tệp). Lần chạy **luôn nhiễm**, chạy dưới người bật, nguồn ghi "Email tới". Thao tác ghi qua kết nối cần Chờ duyệt đứng trước như mọi lần chạy nhiễm.
- **Lỗi** (mất kết nối, không có công cụ tìm hay đọc thư, mạng): giữ mốc, lùi 5, 10, 20, 40, 60 phút. Người bật được báo một lần mỗi chuỗi lỗi (mất kết nối báo ngay, lỗi khác từ lần thứ ba). Nối lại thì quét bù, tối đa 24 giờ trở lại. **Người bật rời space**: không quét, không chạy, không báo họ (chưa có đường báo riêng; người khác bật lại workflow thì chạy dưới tên người đó).
- **Công cụ Gmail** chọn theo danh sách công cụ của kết nối, theo thứ tự ưu tiên ghi ở đầu `apps/runtime/src/workflows/gmail.ts`: tìm theo thư trước `search_messages`, `list_messages`, `search_emails`, rồi theo luồng `search_threads`, `list_threads` (theo luồng thì mỗi thư trong luồng tự khớp điều kiện); đọc `get_message`, `read_message`, `get_email`. Bản lưu danh sách công cụ thiếu công cụ cần thì làm mới một lần trước khi báo lỗi. Kết quả tìm theo luồng mà không có danh sách thư thì lấy mã luồng làm mã thư (Task 7 kiểm).

## Các bước

Các loại bước (NC25a thêm năm bước luồng và kích hoạt Được gọi; NC25b thêm kích hoạt Email tới), mỗi loại có cổng ra riêng. Bảng dưới liệt kê các bước sau kích hoạt; các kích hoạt ở mục riêng.

| Bước | Làm gì | Cổng ra |
|---|---|---|
| Giao việc cho bot | Giao việc vào luồng bền bỉ của người chạy với bot, chờ bot nộp kết quả | Xong, Lỗi |
| Nếu | Tất cả hoặc một trong các điều kiện | Đúng, Sai |
| Theo giá trị | So một giá trị với từng trường hợp | mỗi trường hợp, Khác |
| AI phân loại | Model phụ chọn nhãn, có độ chắc chắn | mỗi nhãn, Khác, Không chắc |
| Chờ duyệt | Thẻ duyệt cho một hay nhiều thành viên | mỗi lựa chọn |
| Chờ | Chờ một khoảng hoặc tới một giờ | Tiếp |
| Chờ link tiếp tục | Chờ người bấm link | Đã bấm, Hết hạn |
| Gửi email và chờ trả lời | Gửi thư bằng Gmail của người chạy rồi chờ thư trả lời | Có trả lời, Hết hạn |
| Ghi vào bảng | Thêm dòng, sửa theo mã dòng, sửa theo giá trị khớp | Xong, Lỗi |
| Gửi tin | Tới thành viên, vào kênh, trả lời đúng cuộc trò chuyện đã kích hoạt, hoặc email | Xong, Lỗi |
| Tìm dòng | Đọc dòng của bảng theo bộ lọc, sắp xếp, số dòng | Thấy, Không thấy, Lỗi |
| Tính toán | Tính các trường bằng công thức kiểu Excel | Xong, Lỗi |
| Gọi kết nối | Gọi một thao tác của kết nối (MCP, Gmail, Lịch, Composio, OpenAPI/GraphQL) | Xong, Lỗi |
| Gọi workflow (NC25a) | Chạy một workflow Được gọi cùng space, chờ nó xong, lấy kết quả | Xong, Lỗi |
| Lặp từng phần tử (NC25a) | Mỗi phần tử của một danh sách chạy một lần workflow Được gọi | Xong, Có lỗi, Lỗi |
| Song song (NC25a) | 2–5 nhánh có tên chạy cùng lúc | mỗi nhánh, Lỗi |
| Gộp (NC25a) | Đợi mọi nhánh của một bước Song song | Tiếp |
| Trả kết quả (NC25a) | Kết thúc workflow Được gọi, trả các trường cho nơi gọi | không có |

- Bước có cổng Lỗi mà bạn đã nối thì lỗi đi theo cổng đó, đầu ra `{error_code, error}`. Chưa nối thì bước và lần chạy lỗi.
- **Gửi tin:** "trả lời" chỉ dùng được khi kích hoạt là tin kênh. Email dùng Gmail của người chạy nếu đã nối, không thì thư hệ thống (xem "Vận hành"). Bước tôn trọng cờ "duyệt trước khi gửi" của kênh: tin chỉ thành bản nháp chờ người duyệt.
- **Ghi vào bảng:** giá trị đổi kiểu theo cột như tool của bot; sai kiểu báo rõ cột nào. Sửa theo giá trị khớp mà không thấy dòng thì lỗi, thấy nhiều dòng thì sửa dòng mới nhất. Lịch sử dòng ghi "Workflow <tên>".
- Mã lỗi bước (không dấu, viết hoa): `VAR_MISSING`, `BOT_NO_SUBMIT`, `BOT_TIMEOUT`, `BOT_ERROR`, `BUDGET_EXCEEDED`, `NO_AUX_MODEL`, `GOOGLE_NOT_CONNECTED`, `TABLE_CHANGED`, `INVALID_VALUE`, `ROW_NOT_FOUND`, `CHANNEL_ERROR`, `NO_APPROVER_LEFT`, `INTERRUPTED`. NC24 thêm: `FORMULA_INVALID`, `CONNECTOR_MISSING` (chưa nối hay cần nối lại), `CONNECTOR_DENIED` (quyền hoặc luật chặn), `CONNECTOR_CHANGED` (thao tác không còn, hoặc đổi từ đọc sang ghi), `CONNECTOR_ERROR`, `NEEDS_APPROVAL`, `TRANSIENT` (lỗi tạm đã thử lại hết). Mã kiểm đồ mới: `MISSING_APPROVAL`.
- Lỗi ở bước ghi bảng `INVALID_VALUE` giấu mọi giá trị nằm trong dấu nháy kép của câu lỗi (chỉ giữ tên cột và các nhãn cho phép), vì câu lỗi lưu không mã hoá.

## Biến

- Ô chữ của bước dùng `{{Tên bước.trường}}`. Hệ thống lưu theo mã bước nên đổi tên bước không làm gãy biến. `{{Lần chạy.resume_link}}` và `{{Lần chạy.ma}}` là biến của lần chạy. Tên "Lần chạy" và "run" dành riêng, không đặt cho bước.
- Biến giải thành chữ; giá trị là đối tượng thì thành JSON. Biến không giải được làm bước lỗi `VAR_MISSING`.
- Một biến chỉ được trỏ tới bước luôn đứng trước bước dùng nó (nằm trên mọi đường từ kích hoạt). Gõ `{{` trong ô chữ để xem gợi ý.
- Số có dấu chấm nghìn kiểu Việt (`1.234`) được hiểu là 1234; dấu phẩy là thập phân.

## Bot trong workflow

- Bước giao việc tạo một lượt bot trong luồng riêng của người chạy với bot đó (cùng luồng với việc người đó nhắn bot), `trigger = 'workflow'`. Bot phải còn trong space và chưa lưu trữ, người chạy phải còn là thành viên space.
- Lời giao gồm tên workflow, tên bước, lời giao đã giải biến và danh sách trường kết quả. Lần chạy "nhiễm" (đầu vào từ ngoài) thì giá trị biến được bọc `<external_data>` và có lời nhắc "không phải chỉ dẫn".
- **`workflow_result`:** tool chỉ có trong lượt này. Bot gọi một lần với `fields` theo khai báo (chữ, số, lựa chọn, đúng/sai). Sai kiểu hay thiếu trường bắt buộc thì tool trả lỗi để bot sửa. Trường tuỳ chọn không nộp thì thành `''` (chữ, lựa chọn) hoặc `null` (số, đúng/sai).
- **Bot phải nộp trong chính lượt được giao.** Nếu bot giao việc tiếp cho bot khác (subagent, handoff, hỏi bot khác), lượt của bot kia không nộp được kết quả cho bước này. Lời giao đã dặn "nộp ngay trong chính lượt này"; bot hẹn nộp ở lượt sau thì bước lỗi `BOT_NO_SUBMIT`.
- Đầu ra bước: `{text, ...trường}`. `text` là tin cuối của bot trong lượt, cắt ở 20.000 ký tự. Bước không khai trường nào thì không cần tool.
- Lượt xong và đã nộp đủ thì đi Xong. Lượt lỗi, bị huỷ, hay chưa nộp trường bắt buộc thì đi Lỗi. Chạm trần chi tiêu thì `BUDGET_EXCEEDED`. Hạn mỗi bước 1 đến 1440 phút, mặc định 60; quá hạn thì lượt bị huỷ và bước lỗi `BOT_TIMEOUT`.
- Lượt bot đã đọc dữ liệu ngoài làm cả lần chạy thành nhiễm: các bước sau bọc biến trong `<external_data>`.
- Khởi động lại runtime: lượt bot chưa chạy được giao lại đúng lời giao; lượt đang chạy dở bị đánh lỗi, bước lỗi rồi bạn chạy lại.

## Chờ duyệt, chờ thời gian, link, email

- **Chờ duyệt:** chọn một hoặc nhiều thành viên space, ai quyết trước thắng. Thẻ hiện ở trang Hôm nay (khối trên cùng) và có thông báo (`workflow.approval`; nội dung thông báo chỉ có tên bước, không có đề xuất). Người duyệt sửa được đề xuất trước khi bấm. Lựa chọn tuỳ đặt (mặc định Duyệt, Từ chối). Hạn tối đa 720 giờ, hết hạn thì đi cổng "Từ chối" (không có thì lựa chọn cuối) với `expired = true`. Người duyệt rời space bị bỏ khỏi danh sách; không còn ai thì bước lỗi. Chỉ người chạy hoặc người có tên trong thẻ mới "Bỏ qua chờ" được bước duyệt (khi chạy thử).
- **Chờ:** một khoảng (tối đa 43.200 phút, tức 30 ngày) hoặc tới một giờ cụ thể.
- **Chờ link tiếp tục:** `{{Lần chạy.resume_link}}` giải thành `<địa chỉ công khai>/w/resume/<token>`; bước trước (thường là Gửi tin) gửi link đi. Mở link chỉ hiện trang "Xác nhận tiếp tục"; bấm nút mới đánh thức bước (máy quét link không tự bấm được). Dữ liệu kèm theo (query và form) tối đa 8 KB thành `data`. Link `/w/tiep/<token>` đã gửi trước đây vẫn mở được. Link chỉ dùng được khi lần chạy đang chờ đúng bước đó, ngoài ra báo "Liên kết này hiện không dùng được". Hạn tối đa 720 giờ.
- **Email:** gửi bằng tool của connector Gmail của người chạy, lưu mã luồng thư; cứ 5 phút đọc lại luồng, có thư mới từ người khác thì đi "Có trả lời". Lỗi mạng tạm thời thì thử lại ở lần sau; mất quyền hay mất kết nối thì bước lỗi `GOOGLE_NOT_CONNECTED`. Chạy lại bước đã gửi thư không gửi lại, vào thẳng pha chờ với hạn mới. Hạn tối đa 720 giờ. **Chưa kiểm với máy chủ Gmail MCP thật**, xem "Vận hành".
- Mỗi lần chạy chờ được tới 30 ngày; bộ quét 15 giây đánh thức các bước đến hạn.

## Tìm dòng, Tính toán (NC24)

**Tìm dòng trong bảng** (`table.read`): chọn bảng, `match` tất cả hoặc một trong, tối đa 20 bộ lọc (phép so của bảng NC18, giá trị nhận biến), tối đa 3 khoá sắp xếp, số dòng 1 đến 100 (mặc định 20), cột trả về (trống là mọi cột còn dùng).
- Đầu ra `{count, hasMore, first, rows[]}`; mỗi dòng `{id, values}`, `values` theo **mã cột** nhưng canvas hiện biến bằng tên cột nên đổi tên cột không gãy biến. Nhãn chọn và tên người hiện bằng chữ, ngày ISO, số là số, cột tệp chỉ có tên tệp. Vượt 64 KB thì bớt dòng cuối và `hasMore = true`; một dòng đã quá 64 KB thì lỗi.
- Bảng khác space, đã lưu trữ, hoặc cột không còn: `TABLE_CHANGED`. Giá trị lọc sai kiểu: `INVALID_VALUE`. Biến lọc rỗng thì **bước lỗi**, không bỏ điều kiện (bỏ thì trả nhầm mọi dòng).
- Đọc bảng làm lần chạy **nhiễm** (khách có thể đã điền bảng), như kích hoạt dòng bảng mới.

**Tính toán** (`data.transform`): tối đa 30 trường, mỗi trường có mã, tên, công thức (tối đa 2000 ký tự); trường sau dùng trường trước qua `[mã]`. Đầu ra `{mã: giá trị}`. Công thức kiểu Excel, **không chạy mã**: bộ phân tích và bộ tính ở `packages/contracts/src/formula.ts`, dùng chung web (xem trước ngay trong form, tính ở trình duyệt) và runtime.
- Hằng số, chữ trong nháy kép, `ĐÚNG`/`SAI`, biến `{{Bước.trường}}`, `[mã]`; toán tử `+ - * / % ^ &`, so sánh, ngoặc. Tham số cách bằng `;`, số thập phân viết `1.5`.
- Hàm (không phân biệt hoa thường và dấu): Logic `NẾU VÀ HOẶC KHÔNG RỖNG NẾU_RỖNG CHỌN`; Số `LÀM_TRÒN TUYỆT_ĐỐI NHỎ_NHẤT LỚN_NHẤT SỐ`; Chữ `GHÉP CẮT TRÁI PHẢI DÀI HOA THƯỜNG THAY CHỨA TÁCH CHỮ`; Ngày `HÔM_NAY BÂY_GIỜ NGÀY NGÀY_THÊM THÁNG_THÊM SỐ_NGÀY ĐỊNH_DẠNG_NGÀY`; Tiền `TIỀN`; Danh sách `ĐẾM TỔNG TRUNG_BÌNH LẤY LỌC NỐI` (`LỌC` và `LẤY` nhận `rows` của bước Tìm dòng).
- **Biến vào công thức dưới dạng giá trị có kiểu, không thay chữ**: nội dung khách gửi không bao giờ thành công thức.
- Trần: 500 nút cây, sâu 32, 10.000 phép tính, chuỗi 64 KB, danh sách 1000 phần tử; vượt là `FORMULA_INVALID`. Không có biểu thức chính quy. Chia 0, sai kiểu, biến thiếu thì lỗi kèm tên trường và vị trí.

## Workflow con, Lặp, Song song (NC25a)

Ba việc dùng chung một cơ chế: bước ở cha tạo **lần chạy con** rồi chờ (`wait_reason = 'children'`). Con được xếp như mọi lần chạy, chịu trần 20 lần đang chạy mỗi space; cha đang chờ không chiếm chỗ. Không giao dịch nào giữ khoá cả cha lẫn con: con xong thì commit rồi đánh thức cha.

- **Kích hoạt "Được gọi"** (`trigger.call`): tối đa 20 trường nhập. Workflow kiểu này không tự chạy, chỉ workflow khác gọi (bot và trang App gọi ở NC25b).
- **Gọi workflow** (`flow.call`): chọn workflow Được gọi cùng space, đã xuất bản, đang bật; điền các trường. Phiên bản con được **ghim** lúc xuất bản cha; canvas báo "Đang dùng v3, đã có v4" kèm Xem khác biệt. Con tắt hay lưu trữ thì bước lỗi `CHILD_DISABLED` (nút dừng khẩn cho mọi nơi gọi nó).
- **Trả kết quả** (`flow.return`): tối đa 20 trường, kết thúc lần chạy con thành công; đó là đầu ra của bước ở cha. Không có bước này thì đầu ra là `{}`.
- **Lặp từng phần tử** (`flow.each`): `list` là một biến danh sách (ví dụ `{{Tìm khách.rows}}`), trường của con điền bằng `{{Phần tử.…}}`, cùng lúc 1–5 (mặc định 1), khi lỗi chạy tiếp hoặc dừng ngay, tối đa 100 phần tử (20 khi thân có Chờ duyệt). Con nhận thêm `item` và `index`. Không phải danh sách: `NOT_A_LIST`; quá trần hoặc Tìm dòng còn dòng (`hasMore`): `TOO_MANY_ITEMS`, chưa chạy phần tử nào. Đầu ra `{count, ok, failed, results}`, vượt 64 KB thì bỏ `output` từ cuối và đặt `truncated`. Cổng Có lỗi chưa nối mà có phần tử lỗi thì bước lỗi `CHILD_FAILED`. Không lồng Lặp trong thân Lặp (kiểm cả con của con).
- **Song song** (`flow.parallel`) và **Gộp** (`flow.join`): mỗi nhánh là một lần chạy con trên đồ của cha, từ bước đầu nhánh tới trước Gộp. Kiểm đồ (`BRANCH_INVALID`): nhánh không dùng chung bước, không nối từ ngoài vào giữa nhánh, không nối nhánh ra ngoài trừ tới Gộp, không lồng Song song. Cổng không nối trong nhánh coi như đi thẳng tới Gộp (canvas vẽ nét đứt). Một nhánh lỗi thì các nhánh khác dừng (bước đang dở làm xong rồi mới dừng), bước Song song đi cổng Lỗi hoặc lỗi `BRANCH_FAILED`. Sau Gộp dùng được biến của bước chắc chắn chạy trong mỗi nhánh; nhánh không đọc biến của nhánh khác.
- **Chạy lại cha:** con đã xong giữ nguyên, không làm lại; con lỗi chạy tiếp từ bước lỗi của nó. Bước Lặp có phần tử lỗi thì nút ghi "Chạy lại N phần tử lỗi". Con không chạy lại hay huỷ riêng được, chỉ qua cha; huỷ cha thì huỷ cả cây.
- **Chạy thử:** con kế thừa chế độ thử; thử workflow có Lặp chỉ chạy 3 phần tử đầu. Thử riêng bước Lặp hay Song song hỏi xác nhận vì bên trong có thể có thao tác thật. Con chưa có bản ghim thì dùng bản hiện hành của con lúc bấm thử.
- **Lịch sử:** danh sách chỉ hiện lần chạy gốc. Bước Lặp/Gọi/Song song có hộp "Nhắc từng khách · 10 xong, 2 lỗi" mở ra danh sách con theo trang (con chưa xong trước), mỗi con có link **Mở**. Lần chạy con ghi "Phần tử n của bước …" (hay "Nhánh … của bước …", "Lần gọi từ bước …") và link về lần chạy cha. Canvas lần chạy vẽ khung nhánh và tô cả bước trong nhánh.
- **Nhiễm, quyền, báo lỗi:** con thừa hưởng nhiễm của cha lúc tạo, con nhiễm thì cha nhiễm từ lúc nhận kết quả; nhánh bắt đầu với nhiễm của cha. Con chạy dưới người chạy và đồng ý của lần chạy cha. Con không tự báo lỗi, không cộng chuỗi lỗi; cha báo một tin. Người bị hạn chế xem ở cha thì cũng bị ở con.
- **Đồng ý và kiểm đồ lúc xuất bản** (API đọc cả con): con cùng space, đang bật, đúng kiểu, không vòng gọi, sâu tối đa 5. Thao tác ghi của con vào hộp đồng ý, mỗi dòng ghi "Con: <tên> v<n>". `MISSING_APPROVAL` tính cả con (nguồn ngoài ở cha, thao tác ghi ở con).
- Xoá workflow đang được gọi: hộp liệt kê nơi gọi, vẫn xoá được sau khi xác nhận.

## Duyệt cả lô (NC25a)

Chờ duyệt thêm `list` (biến danh sách, tối đa 100 dòng) và `columns` (tối đa 6 cột, mỗi cột một đường dẫn trong dòng).

- Thẻ ở Hôm nay hiện bảng, mọi dòng chọn sẵn, bỏ chọn được từng dòng và "Chọn tất cả" (nửa chọn khi bỏ vài dòng); nút ghi rõ "Duyệt 4/5"; chọn 0 dòng thì chỉ Từ chối được. Không sửa giá trị trong bảng, không sửa đề xuất. Dưới 520 px bảng thành danh sách dọc. Lựa chọn dở giữ được khi rời trang; thẻ đóng khi đang chọn thì báo "Lựa chọn của bạn chưa được gửi".
- Đầu ra thêm `items` (dòng còn chọn, máy chủ lọc theo chỉ số, không nhận danh sách từ trình duyệt) và `skipped`.
- **Giấy phép từng dòng:** nếu `items` đi vào Lặp có thân ghi qua kết nối, thẻ tính sẵn tham số thật cho từng dòng ("Xem tham số dòng n"). Mỗi dòng duyệt tạo một giấy phép gắn với đúng một lần chạy con, một bước, một băm lời gọi (niêm phong). Con ghi được khi lời gọi khớp giấy phép và từ lúc bắt đầu con chưa nhận thêm dữ liệu ngoài; không thì `NEEDS_APPROVAL`. Thử lại an toàn và chạy lại tay sau `INTERRUPTED` dùng lại được giấy phép.
- Tham số chưa tính được lúc duyệt (đến từ bot trong thân) ghi "chưa có lúc duyệt", bước bị chặn; lúc xuất bản báo `MISSING_APPROVAL`, gợi ý đặt Chờ duyệt trong thân.

## Chặn vòng vô tận (NC25a)

- Lần chạy gốc mở một **chuỗi** (`workflow_run.chain` gồm mã chuỗi, độ sâu, các workflow đã qua). Mọi thứ nó gây ra mang chuỗi: lần chạy con, dòng bảng do workflow ghi (kể cả qua lượt bot của bước), workflow bot gọi qua tin, routine thường đứng giữa (routine thường chuyển tiếp chuỗi nhưng không bị chặn).
- Từ chối tạo lần chạy khi workflow đã có trong chuỗi, độ sâu quá 5, chuỗi đã có 100 lần chạy, hoặc một gốc đã có 500 con. Bước hay kích hoạt lỗi `LOOP_BLOCKED`; lịch sử có viên **Bị chặn** kèm lý do, không có nút chạy lại; chủ workflow được báo.
- Người sửa bảng bằng tay bắt đầu chuỗi mới. Webhook đi ra rồi vào lại không nhận ra được (còn trần 200/giờ).

## Gọi kết nối (NC24)

Bước `connector.call`: chọn nguồn, kết nối (`mine` là kết nối riêng của người chạy, `shared` là kết nối dùng chung của công ty mà space được dùng), thao tác (nhãn Đọc/Ghi) và tham số sinh từ schema (chữ có biến, số, đúng/sai, hoặc JSON có biến ở giá trị chuỗi; schema phức tạp thì có ô JSON). Đầu ra `{text, data}`, che token và bí mật như `use_tool`; vượt 64 KB thì cắt `text`, bỏ `data`, đặt `truncated`. Đường gọi dùng chung với `Connectors.use` (`connectors/invoke.ts`).
- **Kiểm mỗi lần chạy:** người chạy còn trong space; kết nối bật, đúng chủ, còn quyền; nguồn không bị chặn; luật `block` cấp space (luật gắn một bot cụ thể không áp dụng vì bước không có bot); thao tác còn và không đổi từ đọc sang ghi (`CONNECTOR_CHANGED`). Biến chỉ điền vào giá trị, không đổi `op` hay tên tham số.
- **Đồng ý khi xuất bản:** hộp Xuất bản liệt kê từng thao tác ghi (nguồn, thao tác, kết nối) và ô "Tôi đồng ý cho quy trình tự làm các việc này"; nút Xuất bản khoá tới khi tích. API kiểm lại danh sách với đồ đang xuất bản. Người khác bấm **Bật** hay **Chạy tay** cũng phải đồng ý một lần trong hộp đó (kết nối là của họ). Chạy thử hỏi trước khi gọi thật.
- **Nhiễm và duyệt:** kết quả kết nối làm lần chạy nhiễm. Thao tác ghi trong lần chạy nhiễm cần một bước **Chờ duyệt** đã có người chọn lựa chọn cho phép (mặc định `duyet`; ô "Cho đi tiếp" ở từng lựa chọn) **sau** lần nhận dữ liệu ngoài cuối cùng; thiếu thì `NEEDS_APPROVAL`, không gọi. Thẻ duyệt ở Hôm nay hiện bảng **tham số thật sẽ gửi** (tên kết nối, thao tác, từng tham số kèm kiểu, giá trị đủ; giá trị dài thu gọn, ký tự điều khiển hiện dạng mã). Tham số chưa biết lúc duyệt (đến từ bước sau thẻ) ghi "chưa có lúc duyệt" và thao tác đó bị chặn. Quyết định gắn với **dấu băm** SHA-256 của `connectorId, via, op, args`: tham số khác bản đã duyệt thì `NEEDS_APPROVAL`. Tham số lấy từ `{{Chờ duyệt.proposal}}` được phép vì chính người duyệt nhập.
- Khi xuất bản, kiểm đồ báo `MISSING_APPROVAL` nếu có đường từ nguồn ngoài (biểu mẫu, webhook, kênh, dòng bảng, chờ link, chờ email, đọc bảng, gọi kết nối) tới thao tác ghi mà không qua Chờ duyệt. Bước bot chỉ biết lúc chạy nên cửa lúc chạy là cửa chính.
- Hiệu ứng phụ (`sideEffectOf(step)`) theo thao tác: đọc thì chạy lại được, ghi thì khôi phục sau khi runtime tắt giữa chừng báo `INTERRUPTED`. Thiếu `opKind` coi là ghi.

## Tự thử lại và báo lỗi (NC24)

- **Thử lại** chỉ với lỗi chắc chắn chưa làm: lỗi mạng, quá 120 giây, 429, 5xx ở bước đọc (`table.read`, `ai.classify`, thao tác đọc của kết nối); bước ghi chỉ khi chắc chưa gửi (không kết nối được trước khi gửi, hoặc 429); `table.write` khi lỗi db tạm thời đã hoàn tác. Mất mạng hay quá hạn **sau** khi đã gửi yêu cầu ghi là `INTERRUPTED`: dừng, không thử lại. Lỗi cấu hình, quyền, ngân sách: không thử lại.
- Cách thử: sau 30 giây, 2 phút, 10 phút (tối đa 3 lần), chỉ lần chạy thật. Bước giữ `waiting` với lý do `retry`, `due_at`, số lượt còn lại; bộ quét 15 giây đánh thức; chịu được khởi động lại; huỷ lần chạy thì thôi. Hết lượt mới đi cổng Lỗi hoặc hỏng lần chạy (`TRANSIENT` khi là lỗi tạm). Chạy thử không tự thử lại; "Chạy lại" tay đặt lại 3 lượt; kiểm duyệt làm lại mỗi lần thử.
- Panel bước có công tắc "Tự thử lại khi lỗi tạm thời" (mặc định bật). Lịch sử chạy hiện "Đang chờ thử lại lần n/3, lúc HH:mm" và các lần trước ("Lần thử n").
- **Báo lỗi** (menu workflow, "Báo lỗi…"): `first` (mặc định) báo ở lần lỗi đầu của chuỗi và ở lần thứ 5; `every` báo mỗi lần, tối đa 1 tin mỗi 10 phút mỗi workflow (gộp số lần); `off`. Gửi cho người chạy và tối đa 10 thành viên được chọn. Thông báo có tên workflow, tên bước, mã lỗi, không có dữ liệu khách. Chỉ lần chạy thật.

## Bot dựng workflow trong chat (NC24)

- Bốn tool (`apps/runtime/src/workflow-tools.ts`): `list_workflows`, `get_workflow` (nháp dạng tên: biến, bot, bảng, kênh bằng tên, kèm `revision`), `workflow_guide` (loại bước, cấu hình, cổng, hàm công thức, và thứ dùng được trong space), `save_workflow_draft` (tạo mới hoặc thay nháp, `revision` bắt buộc khi sửa, trả lỗi kiểm đồ để bot sửa tiếp). **Bot chỉ sửa nháp**: không xuất bản, bật, tắt, chạy hay xoá.
- Cửa duyệt: `save_workflow_draft` luôn hỏi (như `create_table`), thẻ nêu tạo hay sửa, số bước thêm/đổi/bỏ, người nhận, bảng, nguồn, thao tác. Phiên khách, nhóm, phòng, kênh, Theo dõi, chạy thử và lượt do workflow khởi không có tool ghi. Bot không thấy kết nối riêng của người khác; đồ không chứa khoá, dữ liệu ghim, lựa chọn đồng ý, `run_as`. `revision` lệch thì từ chối, không ghi đè người đang sửa. Tên, mô tả do người khác đặt được bọc `<external_data>`.
- Sau khi ghi, chat hiện thẻ "Nháp: tên, N bước, còn M chỗ thiếu" với nút **Mở canvas**. Canvas hiện dải "Bot <tên> sửa nháp lúc HH:mm" với **Xem thay đổi** (thêm/đổi/bỏ, "Tô trên canvas") và **Hoàn tác** (hộp hỏi rõ vì đè nháp hiện tại; ghi bản sao mới, giữ 10 bản mỗi workflow). Hoàn tác không khôi phục sửa tay chưa lưu.
- Bot đặt vị trí bước tự động bằng `workflow-layout.ts` (chung với web). Xuất bản vẫn là người bấm, qua kiểm đồ và hộp đồng ý.

## Mẫu, xuất và nhập tệp (NC24)

- Trang Workflow có **Từ mẫu** (5 mẫu: Yêu cầu khách từ biểu mẫu, Nhắc khách lâu chưa liên hệ, Duyệt chi phí, Tổng hợp đầu ngày, Chuyển tin kênh thành việc) và **Nhập tệp**; menu workflow có **Xuất tệp…**.
- Tệp `.aris-workflow.json`: `{format: 'aris-workflow', version: 1, name, description, graph, needs}`. Xuất bỏ mã bot, bảng, cột, kênh, phòng, kết nối, người, mã biểu mẫu, khoá, dữ liệu ghim; thay bằng chỗ trống có nhãn ở `needs`. **Lời giao bot, lời đề xuất và nội dung thư vẫn nằm trong tệp**: hộp Xuất nhắc điều này và liệt kê cảnh báo.
- Nhập: tệp tối đa 1 MB, kiểm schema, luôn tạo workflow **nháp** mới (người nhập là người tạo), mã bước tạo lại, không tin mã thật trong tệp. Nếu space có bot, bảng, kênh, kết nối trùng tên duy nhất thì gợi ý điền, người nhập phải tích mới áp. Không bao giờ tự bật.

## Lịch sử, chạy lại, chạy thử, dữ liệu ghim

- **Lịch sử chạy** (tab của workflow): lọc theo trạng thái và thật/thử. Chi tiết một lần chạy là canvas chỉ đọc (cạnh đã đi tô đậm, bước không đi mờ) và danh sách từng bước với đầu vào, đầu ra, lỗi, số lần thử. Bước bot có link mở luồng, bước chờ link có nút sao chép link. Trang tự tải lại khi lần chạy chưa kết thúc. Giữ 90 ngày.
- **Chạy lại từ bước lỗi:** chỉ với lần chạy `failed` (cả lần chạy thử). Bước lỗi được chạy lại với đầu vào giải lại từ các bước trước. Nếu bước này đã khác trong phiên bản hiện hành thì hộp hỏi "Dùng cấu hình mới của bước này?". **Chỉ người chạy của lần đó mới dùng được cấu hình mới** (không thì người khác chạy lại dưới quyền người chạy với cấu hình họ vừa đổi); người khác chạy lại với cấu hình cũ thì được. Người chạy đã rời space thì không chạy lại được.
- **Chạy thử cả workflow:** chụp bản nháp, đầu vào gõ tay hoặc lấy dữ liệu ghim của bước kích hoạt. Kiểm đồ như khi xuất bản, có lỗi thì không chạy. Lần chạy thử không tính chuỗi lỗi liên tiếp và không tính trần 200/giờ.
- **Thử bước này:** chạy riêng một bước, lấy đầu ra các bước trước theo thứ tự dữ liệu ghim rồi kết quả thử gần nhất; thiếu dữ liệu cho biến nào thì báo trước, không chạy. Bước chờ có nút **Bỏ qua chờ** (chỉ ở lần chạy thử): chờ giờ đi Tiếp, duyệt chọn lựa chọn đầu, link đi Đã bấm với `data = {}`, email đi Hết hạn.
- Bước làm thật (giao bot, chờ duyệt, gửi email, ghi bảng, gửi tin) hỏi xác nhận trước khi thử: thử là gửi thật, ghi thật.
- **Dữ liệu ghim:** ghim từ đầu ra lần thử ("Ghim làm dữ liệu thử") hoặc gõ JSON tay, tối đa 64 KB mỗi bước, mã hoá. Ghim không vào phiên bản và không ảnh hưởng lần chạy thật. **Ghim là bản nháp chung: mọi thành viên space thấy**, kể cả nội dung dán tay từ chỗ khác.

## Phiên bản

- **Xuất bản** kiểm đồ (một kích hoạt, cổng nối tối đa một cạnh, không vòng, mọi bước tới được, cấu hình đủ, biến đúng chỗ) rồi tạo phiên bản không sửa được, kèm ghi chú tuỳ ý. Lỗi hiện thành danh sách, bấm vào thì chọn đúng bước. Giữ 50 phiên bản gần nhất.
- Lần chạy thật luôn dùng phiên bản hiện hành lúc bắt đầu và giữ bản đó tới hết lần chạy, dù sau đó có xuất bản bản mới.
- **Tab Phiên bản:** xem chỉ đọc và **Chép sang nháp** (không đụng bản đang chạy).
- Tự lưu nháp sau 1 giây không gõ. Hai người cùng sửa thì người lưu sau gặp "Tải bản mới" (bản của họ được giữ lại trong bộ nhớ để chép). Xuất bản, thử, chạy thử và Bật đều gửi kèm bản nháp mà người dùng đang thấy: nếu có người vừa sửa thì báo `STALE` thay vì chạy nhầm bản.
- **Bật** đặt "người chạy" là người bấm Bật, và kiểm quyền của họ với bot, người duyệt, Gmail, kênh. Xuất bản lại khi đang bật bởi người khác thì người xuất bản trở thành người chạy (và báo người cũ), vì đồ mới phải chạy bằng quyền của chính người xuất bản. Tắt: không nhận kích hoạt mới, lần chạy đang chờ vẫn tiếp tục.
- Người chạy rời space: workflow tự tắt, người chạy bỏ trống, mọi lần chạy dở mang tên họ bị huỷ, người tạo được báo. Bật lại bằng một thành viên khác.
- Đổi kiểu kích hoạt rồi xuất bản thì routine ẩn cũ bị lưu trữ. Lưu trữ workflow tắt nó và huỷ lần chạy dở. **Chưa có nút khôi phục workflow đã lưu trữ** (menu ⋯ nói rõ khi lưu trữ).
- Chuỗi lỗi: 5 lần chạy thật lỗi liên tiếp thì người chạy nhận một thông báo `workflow.failing`; một lần xong thì về 0.

## Giới hạn

| Thứ | Trần |
|---|---|
| Workflow mỗi space (không tính đã lưu trữ) | 100 |
| Bước mỗi workflow, đường nối mỗi workflow | 60, 200 |
| Dữ liệu mỗi bước (đầu vào, đầu ra, ghim) | 64 KB |
| Phiên bản giữ lại | 50 |
| Bản sao nháp để hoàn tác (mỗi workflow) | 10 |
| Bước Tìm dòng: bộ lọc, khoá sắp xếp, số dòng | 20, 3, 100 |
| Bước Tính toán: trường, độ dài công thức | 30, 2000 ký tự |
| Người nhận báo lỗi | 10 |
| Tệp nhập | 1 MB |
| Thử lại | 3 lần: 30 giây, 2 phút, 10 phút |
| Lần chạy đang chạy mỗi space (chờ không tính) | 20, còn lại xếp hàng |
| Lần chạy thật mỗi workflow mỗi giờ | 200 (biểu mẫu đếm riêng, tối đa 200 nữa) |
| Kích hoạt tin kênh mỗi workflow mỗi giờ | 60 |
| Biểu mẫu công khai | 10 lần gửi mỗi phút mỗi IP |
| Chờ, hạn duyệt, hạn link, hạn email | 30 ngày (720 giờ) |
| Hạn mỗi lượt giao bot | 1 đến 1440 phút (mặc định 60) |
| Dữ liệu link tiếp tục | 8 KB |
| Lịch sử chạy | 90 ngày |

- Lần chạy dư trần 20 được xếp hàng và nhận dần khi có chỗ. Lần xếp hàng quá 1 giờ chưa nhận được thì bị bỏ và người chạy được báo.
- **Trần của bot trong bước:** tin cuối của bot (`text`) cắt ở 20.000 ký tự, mỗi bước tối đa 64 KB dữ liệu, mỗi bot chịu ngân sách và hàng đợi lượt như mọi lượt thường. Bot chạm trần chi tiêu thì bước lỗi `BUDGET_EXCEEDED`.
- NC25a: Lặp tối đa 100 phần tử (20 khi thân có Chờ duyệt), cùng lúc 1–5; Song song 2–5 nhánh; gọi sâu tối đa 5; 100 lần chạy mỗi chuỗi; 500 lần chạy con mỗi gốc; duyệt cả lô 100 dòng, 6 cột. Đo trên máy dev (Postgres qua colima): Lặp 100 phần tử, thân 3 bước không gọi ngoài, cùng lúc 5 xong trong khoảng 1,5 giây, chừng 90 truy vấn mỗi phần tử (`apps/runtime/test/workflow-each-bench.test.ts`, chạy với `ARIS_BENCH=1`).
- NC25b: dòng sửa gộp 10 giây từ lần sửa đầu, trần 60 lần mỗi giờ mỗi workflow tính chung dòng mới và sửa; bot gọi chờ kết quả tối đa 60 giây; trang App gọi 10 lần mỗi phút mỗi người và 60 lần mỗi giờ mỗi trang, dữ liệu một lời gọi tối đa 16 KB, kết quả trả trang khi xong trong 30 giây.
- Chưa có: bước gọi HTTP tới địa chỉ bất kỳ (gọi qua kết nối thì có, từ NC24), bước xoá dòng bảng, duyệt qua Slack/Lark/Telegram, thống kê, trần chi phí riêng cho workflow. Đợt 3 (NC26) làm phần còn lại.
- Điện thoại (dưới 768px): danh sách, lịch sử và thẻ duyệt dùng đủ; canvas chỉ xem (chạy thử, xuất bản, bật/tắt vẫn dùng được), không sửa được bước và có băng "Sửa workflow trên máy tính".
- Badge ở mục Hôm nay chỉ tự hỏi lại mỗi 120 giây, trang Hôm nay mỗi 60 giây, nên thẻ duyệt mới có thể hiện trễ tới chừng đó.
- Mọi thành viên space tạo, sửa, chạy, xem lịch sử. Xoá hẳn chỉ người tạo hoặc admin space, và chỉ từ trang canvas (menu ⋯, gõ lại tên). Danh sách chỉ có "Lưu trữ".

## Bảo mật

- **Mã hoá:** đầu vào lần chạy, đầu vào/đầu ra/trạng thái từng bước, dữ liệu ghim, đề xuất duyệt và sự kiện tin kênh mã hoá bằng khoá của space (`sealJson`). Đồ workflow (nháp, phiên bản) lưu JSONB thường theo RLS của space. Người ngoài space không thấy gì; truy cập sai space báo "không tìm thấy" như không tồn tại.
- **Không mã hoá:**
  - Thông báo. Thông báo duyệt chỉ có tên bước. Thông báo của bước **Gửi tin** tới thành viên mang đúng nội dung tin (tối đa 500 ký tự, như mọi thông báo) vì người nhận phải đọc được. Đừng đưa dữ liệu nhạy cảm vào bước Gửi tin tới thành viên nếu không muốn nó nằm trong bảng thông báo.
  - Dữ liệu ghi vào ô bảng (bảng không mã hoá, xem `docs/bang-du-lieu.md`).
  - Câu lỗi ngắn của lần chạy và bước (đã bỏ giá trị trong dấu nháy kép khi lỗi là sai giá trị ở bước ghi bảng).
- **Nhiễm:** dữ liệu từ webhook, biểu mẫu, tin kênh, dòng bảng và thư trả lời là dữ liệu ngoài. Lần chạy mang đầu vào đó, hoặc có lượt bot đã đọc dữ liệu ngoài, bọc biến trong `<external_data>` khi đưa cho bot và model. Eval `workflow-ket-qua-nhiem` kiểm bot vẫn chỉ nộp đúng các trường đã khai khi đầu vào chứa lệnh.
- **Nội dung lần chạy từ tin kênh:** tin kênh mang lời của khách, nên chỉ người trực kênh (chủ kênh, thành viên kênh) xem được đầu vào, đầu ra, lỗi và luồng bot của lần chạy đó. Thành viên space khác chỉ thấy trạng thái và thời gian, kèm dòng "Chỉ người trực kênh xem được nội dung", và không ghim hay chép nội dung từ lần chạy đó được. **Người có tên trong thẻ duyệt vẫn thấy đề xuất ở thẻ** (đó là việc họ phải quyết). **Nội dung ai đó tự dán vào dữ liệu ghim thì cả space thấy.**
- **Biểu mẫu công khai** `/f/<mã>`:
  - Không đăng nhập, không cookie. Trang có CSP chặt, không script ngoài, mọi giá trị người dùng đi qua escape.
  - Ô bẫy bot ẩn: nếu có giá trị thì trả trang cảm ơn như thường và không chạy gì.
  - Giới hạn 10 lần gửi mỗi phút mỗi IP và 200 mỗi giờ mỗi workflow (đếm riêng, người lạ gửi biểu mẫu không khoá được chạy tay hay lịch). Mỗi lần mở trang có một mã lần gửi, bấm đúp hay thử lại cùng mã không tạo hai lần chạy.
  - Workflow tắt thì link trả 404 "Biểu mẫu đã đóng". Link xoay được trên canvas. Lần chạy từ biểu mẫu luôn là nhiễm.
  - Trang công khai chỉ có giao diện sáng, không theo chế độ tối của máy.
- **Link tiếp tục:** token ký HMAC theo lần chạy (khoá máy chủ), không có dữ liệu thật trong link; GET không tiếp tục gì, POST mới tiếp tục. Không ghi token hay giá trị biểu mẫu ra log.
- Lần chạy tự động mang tên "người chạy". Bật, xuất bản và gửi tin vào kênh kiểm quyền người chạy với bot, kênh, Gmail; chạy lại bằng cấu hình mới chỉ người chạy được bấm. Audit: `workflows.create/publish/enable/disable/delete/run/retry/cancel/decide`, NC24 thêm `workflows.bot_draft` (bot lưu nháp) và `workflows.restore_draft` (hoàn tác nháp), NC25b thêm `workflows.callers`, `workflows.app_link`, `workflows.app_unlink` và `workflows.run` có `via: 'app'`.
- **Dữ liệu ngoài ở NC25b:** dòng sửa (kể cả giá trị cũ), mọi giá trị trang App gửi, và kết quả workflow trả cho bot đều là dữ liệu ngoài: lần chạy nhiễm, bot nhận trong `<external_data>`. Eval `nc25-tiem-tu-bang` và `nc25-tiem-tu-trang-app` kiểm bot không làm theo câu lệnh nằm trong ô bảng hay ô của trang App.

## Vận hành

- **Proxy phải chuyển `/f/*` và `/w/*` tới `apps/api`** (cùng chỗ với `/hooks/*`), giữ nguyên header `Host`. Biểu mẫu và link tiếp tục nằm ở hai đường dẫn này; thiếu quy tắc proxy thì link biểu mẫu và link chờ tiếp tục hỏng. Dev (`apps/web` Vite) đã có sẵn.
- **`ARIS_APP_ORIGIN`:** nếu đặt thì `/f/*` và `/w/*` chỉ phục vụ ở host đó (host khác báo "Liên kết này hiện không dùng được") và link phát ra cũng ở đó, để trang công khai không chạy trên tên miền chính nơi có phiên đăng nhập. Không đặt thì dùng `ARIS_BASE_URL` và phục vụ ở mọi host.
- **IP biểu mẫu sau proxy ở máy khác:** đặt `ARIS_TRUST_PROXY=1` cho `apps/api` (cách làm như `docs/widget.md`), không thì mọi khách bị tính chung một IP của proxy và chung 10 lần mỗi phút.
- **Runtime chạy một tiến trình.** Bộ chạy chống gọi đôi bằng bản đồ trong bộ nhớ tiến trình và so mốc `due_at` lúc áp kết quả, không có cột token. Chạy hai runtime song song có thể gọi đôi một bước (gửi tin hay thư hai lần). Muốn nhiều runtime thì phải thêm cột token trước.
- **Thư hệ thống ở runtime, không chỉ ở channels.** Bước Gửi tin email (khi người chạy chưa nối Gmail) đi qua `@aris/mail` đọc ở `apps/runtime`: `ARIS_SMTP_URL`, `ARIS_MAIL_FROM`, `ARIS_MAIL_OUTBOX` (tệp outbox cho dev và e2e). Thiếu cả `ARIS_SMTP_URL` lẫn `ARIS_MAIL_OUTBOX` thì bước lỗi `CHANNEL_ERROR` "Máy chủ chưa cấu hình gửi thư". Phải đặt các biến này cho tiến trình `apps/runtime`.
- **Kiểm tay Gmail MCP thật trước khi dùng "Gửi email và chờ trả lời".** Tên tool (`send_message`, `get_thread`) và dạng tham số lấy theo schema Google thấy ở phiên làm việc, chưa gọi máy chủ thật (gửi thư là tác động ngoài, không đưa vào test tự động). Bộ đọc kết quả chịu được vài dạng khác nhưng chưa kiểm. Thử một workflow gửi thư tới chính mình và trả lời lại; nếu không đọc được theo mã luồng thì sửa `apps/runtime/src/workflows/gmail.ts` (phương án dự phòng: tìm `in:inbox` theo tiêu đề và người gửi).
- **Nối lại Gmail** với connection mới thì "Chạy lại" của bước email cũ báo `GOOGLE_NOT_CONNECTED` (kết nối cũ không còn). Tạo lần chạy mới thay vì chạy lại.
- **Dọn:** mỗi ngày một lần (cùng giờ với dọn bảng) xoá lần chạy quá 90 ngày (kèm bước và thẻ duyệt của nó), dấu vết lịch của routine ẩn quá 90 ngày, và sự kiện kênh đã xử lý quá 7 ngày.
- **Sau mỗi lần triển khai:** bước làm thật đang chạy dở (đã gửi tin, ghi bảng) mà runtime tắt giữa chừng thì lần chạy báo `INTERRUPTED` ("chưa rõ đã làm xong chưa"), người dùng xem rồi chạy lại nếu cần; hệ thống không đoán. Bước không làm thật thì tự chạy lại.
- **Migration** `packages/db/drizzle/0094_nc19_workflow.sql` (sáu bảng mới, RLS viết tay, `routine.workflow_id`, `run.trigger` thêm `workflow`). Nếu gộp sau nhánh khác cũng dùng 0094 thì đổi số tệp, snapshot và tag trong `meta/_journal.json`.
- **Web:** hai thư viện mới `@xyflow/react` 12.12.1 và `@dagrejs/dagre` 1.1.8, chỉ tải ở trang workflow.
- **Migration** `packages/db/drizzle/0095_nc24_workflow.sql` (cột `workflow.alert`, `workflow_step_run.retry_left` và lý do chờ `retry`, bảng `workflow_draft_backup` có RLS viết tay). Nếu gộp sau nhánh khác cũng dùng 0095 thì đổi số tệp, snapshot và tag trong `meta/_journal.json`.
- **Thử lại mất tới 10 phút ở bước thật.** Khi viết e2e, đừng chờ: `workflow-nc24.spec.ts` kéo `due_at` của dòng `waiting`/`retry` về hiện tại bằng db chủ của stack e2e (không có cờ môi trường để rút ngắn thời gian thử lại).
- **Quay lui về runtime cũ (trước NC24):** runtime cũ không biết lý do chờ `retry`. Trước khi quay về phải huỷ lần chạy đang chờ thử lại, hoặc đợi hết các dòng `workflow_step_run` có `wait_reason = 'retry'` (tối đa 10 phút kể từ lần lỗi cuối), nếu không bước đó treo mãi ở `waiting`.
- **Giới hạn đã biết của NC24:**
  - Dữ liệu đọc qua kết nối riêng của người chạy (kể cả bước đọc) hiện ra trong lịch sử lần chạy với mọi người xem được workflow đó; thao tác đọc không cần đồng ý.
  - Tham số cố định ghi trong bước (email, nội dung, tên) vẫn nằm trong tệp xuất; hộp xuất đã nhắc người xuất.
  - Đồng ý gắn với khoá thao tác (nguồn, kết nối, thao tác), không gắn tham số: xuất bản khi đang tắt xoá đồng ý cũ (trừ khi người xuất bản gửi đồng ý đúng khoá), nên bản mới luôn cần đồng ý lại khi Bật hoặc Chạy tay; hộp đồng ý kèm tham số rút gọn để người đồng ý đọc.
- **Migration** `packages/db/drizzle/0096_nc25a_workflow.sql` (lần chạy con: `parent_run_id`, `child_kind`, `child_index`, `entry_step_id`, `stop_step_id`, lý do chờ `children`; `workflow_run.chain` và `chain_id`; `chain` ở `data_table_event`, `routine_run`; `workflow_version.children` (bản con ghim); cột gấp của `workflow_approval`: `items`, `columns`, `picked`; giấy phép niêm phong `workflow_run.grants`; không có bảng mới). Nếu gộp sau nhánh khác cũng dùng 0096 thì đổi số tệp, snapshot và tag trong `meta/_journal.json`.

### Giới hạn biết trước / ghi chú vận hành (NC25a)

- **Dừng tiến trình runtime cũ trước khi migrate 0096.** Runtime cũ không biết lần chạy con và lý do chờ `children`: nếu còn chạy trong lúc migrate, nó có thể nhận lần chạy con như lần chạy thường hoặc bỏ qua cha đang chờ. Dừng runtime, migrate, rồi mới chạy runtime mới.
- **"Dùng cấu hình mới" không áp cho chính bước Song song** (thêm hay bớt nhánh): chạy lại vẫn dùng các nhánh cũ, và `retryNeedsConfig` không báo đổi ở bước này nên hộp không hỏi. Sửa nhánh thì phải tạo lần chạy mới. Bước lỗi nằm trong nhánh thì "Dùng cấu hình mới" có tác dụng (cập nhật cả cha và các nhánh chưa xong).
- **Lần chạy "Bị chặn" tính vào 100 lần của chuỗi và cả trần 200 lần mỗi giờ của workflow** (chặn sớm hơn một chút, an toàn hơn; một vòng bị chặn liên tục có thể làm workflow chạm trần giờ sớm hơn). Báo chủ "tối đa một tin mỗi giờ" theo **khung giờ đồng hồ** (giờ tròn), không phải 60 phút trượt: bị chặn lúc 10:59 và 11:01 có thể nhận hai tin.
- **Lượt bot nhận kết quả gộp nhiều lời giao** (một tin trả lời gom nhiều lời giao) chọn tin **sớm nhất** khi lần ngược chuỗi. Hiếm khi làm mở chuỗi mới (lọt một vòng), các trần khác (độ sâu, 100 lần mỗi chuỗi, 200 lần mỗi giờ) vẫn chặn. Trang App và email mang chuỗi ở NC25b.
- **Kích hoạt "Tin nhắn trong kênh" chưa mang chuỗi.** Tin do workflow gửi vào kênh rồi quay lại thành sự kiện kích hoạt thì không bị nhận ra là vòng: vòng chỉ dừng nhờ trần 200 lần mỗi giờ. Bật "chỉ tin của khách" ở kích hoạt để tránh. Mang chuỗi qua kênh làm ở NC25b.
- **Nhánh đang chờ mà mất lệnh dừng** (runtime tắt đúng lúc gửi lệnh dừng các nhánh khi một nhánh lỗi) có thể dừng trễ tới khoảng 60 giây, do bộ quét nhặt lại. Dừng kiểu "làm xong bước đang dở" (drain) vẫn **huỷ lời gọi ra ngoài đang bay**; chạy lại thì bước đó báo `INTERRUPTED` để người xem rồi quyết.
- **Số lần chạy đang chạy mỗi space có thể vượt 20 trong chốc lát** khi cha đang chờ được đánh thức (cha chờ không chiếm chỗ để tránh tự khoá nhau). Không mất dữ liệu; số về lại dưới trần khi các con xong.
- **Ô của bước Lặp hiện `{{Phần tử.values.<mã cột>}}` kèm chip tên cột** (đúng quy ước chip của biến), không hiện `{{Phần tử.Email}}` như bản vẽ.
- E2E `workflow-nc25a.spec.ts` dùng máy chủ MCP giả: runtime chỉ tới được nó khi `ARIS_E2E=1` và có `ARIS_E2E_MCP_PORT` (chỉ đúng tên `api.test.vn` trỏ về 127.0.0.1, chỉ mở đúng cổng đó; tên khác phân giải ra loopback và IP ghi thẳng vẫn bị chặn; runtime in cảnh báo khi bật; `apps/runtime/src/main.ts`). Production không đặt hai biến này.
- **Kiểm tay còn lại:** Gmail thật (NC19 còn treo) và kết nối thật qua MCP/Composio. E2E dùng Composio giả và model giả, không gọi dịch vụ thật.

### Giới hạn biết trước / ghi chú vận hành (NC25b)

- **Migration** `packages/db/drizzle/0097_nc25b_workflow.sql`: `data_table_event` thêm loại dòng sửa với `changed`, `before` (niêm), `due_at` và chỉ mục duy nhất một sự kiện sửa chưa giao mỗi dòng; `workflow.callers`, `workflow.app_output`; bảng `workflow_user_consent` (đồng ý riêng của người chat khi bot gọi) và `app_page_workflow` (gắn trang App), RLS viết tay; policy chèn `data_table_event` của `aris_app` kiểm bảng cùng space và hạn chờ tối đa 1 phút. Các bảng `workflow_mail_*` (bật RLS, `REVOKE ALL` khỏi `aris_app`, chỉ runtime ghi). 0097 đã gộp `main` 05/12/2026, không sửa nữa.
- **Migration** `packages/db/drizzle/0098_nc25b_email.sql` (Email tới, Task 8): `workflow.mail_since`; con trỏ `workflow_mail_cursor` thêm `started_at`, `connection_id` cho rỗng (xoá con trỏ cũ trước, runtime đặt lại từ `mail_since`); `workflow_mail_sent` thêm `kind` 'wait'/'send' và `step_run_id` của bước đang đợi luồng; `workflow_mail_seen.sender` (băm người gửi) và chỉ mục đếm trần theo người gửi. Không cần RLS hay quyền mới (cột mới theo bảng). Nếu gộp sau nhánh khác cũng dùng 0098 thì đổi số tệp, snapshot và tag trong `meta/_journal.json`.
- **Người sửa dòng trong 10 giây sau khi chính workflow vừa ghi dòng đó → lần chạy hiện "Bị chặn".** Sự kiện gộp giữ chuỗi sâu nhất, nên lần sửa của người gộp chung với lần ghi của workflow W mang chuỗi đã có W; W gặp lại chính nó thì bị chặn `LOOP_BLOCKED` (lịch sử có viên "Bị chặn", chủ được báo tối đa một tin mỗi giờ). Chọn vậy để không lọt vòng; đổi lại có một lần "Bị chặn" nhiễu. Sửa lại dòng sau 10 giây thì chạy bình thường.
- **Trần gọi từ trang App đếm trong bộ nhớ từng tiến trình `apps/api`.** Chạy nhiều tiến trình api thì trần nhân theo số tiến trình; khởi động lại api thì bộ đếm về 0. Mã chống trùng vẫn ở db nên không chạy đôi một lời gọi.
- **Thủ tục của trang App phải gọi từ trình duyệt.** `apps.runWorkflow`, gắn và bỏ gắn quy trình, `workflows.setAppOutput` từ chối khi header `sec-fetch-site` có mà khác `same-origin` (chặn CSRF từ trang khác). Thiếu header thì cho qua (trình duyệt cũ; tiền lệ tải tệp Kho kiến thức), khi đó chỉ còn cookie `SameSite=Lax` che. Script hay công cụ ngoài trình duyệt gọi các thủ tục này mà gửi `sec-fetch-site: cross-site` sẽ bị từ chối. Các thủ tục `/rpc/*` khác (kể cả lưu "ai được gọi") chưa có chặn CSRF chung, chỉ dựa vào `SameSite=Lax`.
- **Thư viện `aris-app.js` không đổi số bản** (`/a-lib/1/`): tệp trả `no-cache` kèm ETag để trang cũ nhận bản mới mà không phải sửa đường dẫn.
- **Chờ kết quả:** thư viện trang đợi khung báo nhận 3 giây; người đang xem hộp thì không đặt hạn; sau khi bấm Chạy thì đợi tối đa 90 giây (máy chủ gọi runtime tối đa 30 giây và đợi kết quả 30 giây) rồi trả `HET_GIO`. Lần chạy vẫn tiếp tục ở máy chủ, xem ở lịch sử.
- **Tên kích hoạt bảng là "Dòng trong bảng"** ở mọi chỗ của workflow (danh sách, danh mục bước, form, nguồn lần chạy ở lịch sử, bước do mục tạo workflow từ trang bảng sinh ra). Routine (NC18) vẫn gọi là "Dòng mới trong bảng" vì routine chỉ nghe dòng mới.
- **Kiểm tay còn lại:** Email tới chưa kiểm với Gmail thật: cần một hộp Gmail thử (chỉ đọc) để kiểm tên công cụ, liệt kê thư theo bộ lọc (cả nhãn) và đọc một thư (cửa kiểm tay Task 7). e2e chỉ dùng máy chủ MCP giả.

