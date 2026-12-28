# Bảng dữ liệu

Bảng là chỗ lưu dữ liệu có cột, có kiểu, có dòng cho việc lặp lại: danh sách khách, đơn hàng, việc theo dõi. Người sửa tay trên web, bot đọc và ghi qua tool có duyệt.

## Bảng khác Memory và Kho kiến thức thế nào

- **Memory:** ghi chú tự do của bot về người và việc, một văn bản Markdown.
- **Kho kiến thức:** tài liệu để tìm và trích dẫn.
- **Bảng:** dữ liệu có cột, có kiểu, có dòng. Người sửa tay được, bot truy vấn theo điều kiện (lọc, sắp xếp, tìm, phân trang).

Bảng nằm trong space và theo quyền của space: mọi thành viên space tạo bảng, đổi cột, sửa dòng. Chỉ người tạo bảng hoặc admin space xoá hẳn bảng. Người ngoài space không thấy bảng; truy cập sai space báo "không tìm thấy" như bảng không tồn tại. Cột đầu tiên là tiêu đề của dòng (trên thẻ kanban, thẻ điện thoại, thẻ duyệt, lịch sử).

## Kiểu cột

| Kiểu | Giá trị | Ghi chú |
|---|---|---|
| Chữ | tối đa 10.000 ký tự | Bỏ ký tự điều khiển, giữ xuống dòng và tab |
| Số | số hữu hạn | Làm tròn theo số lẻ (0 đến 4); định dạng thường, VND hoặc phần trăm |
| Ngày | `YYYY-MM-DD`, hoặc ngày giờ | Ngày giờ lưu theo UTC, hiện theo múi giờ của người xem |
| Chọn | một hoặc nhiều lựa chọn | Mỗi lựa chọn có nhãn và một trong 8 màu |
| Người | thành viên space, một hoặc nhiều | Người rời space thì giá trị giữ, hiện "Người đã rời" |
| Tệp | tối đa 10 tệp mỗi ô, mỗi tệp tối đa 10 MB | Tệp thuộc cùng space |

- **Đổi kiểu cột** chỉ được khi mọi giá trị hiện có đổi được (chữ và số, chữ sang chọn, chọn sang chữ, ngày và chữ, một và nhiều). Không được thì báo số dòng hỏng kèm 3 ví dụ và không đổi gì. Cột đang là cột nhóm kanban, nằm trong bộ lọc routine "dòng mới" hay trong cột/bộ lọc của trang App thì không đổi kiểu được (báo nơi đang dùng, như khi xoá cột). Đổi kiểu xong, điều kiện lọc và sắp xếp đã lưu trong dạng xem mà không còn hợp lệ với cột đó được gỡ cùng lúc.
- **Xoá cột** là ẩn cột; giá trị cũ giữ 30 ngày rồi job dọn hằng đêm bỏ hẳn. Tên cột đã xoá dùng lại được ngay.
- **Xoá lựa chọn:** dòng đang dùng lựa chọn đó mất giá trị ô.
- Không xoá được cột đang là cột nhóm của một kanban, hoặc đang được trang App hay routine dùng; máy chủ báo rõ dạng xem, trang, routine nào.

## Lưới, kanban, lọc, sắp xếp

- Trang bảng có các **dạng xem** (tối đa 20 mỗi bảng, dùng chung cho cả space): lưới hoặc kanban. Mỗi bảng luôn có ít nhất một dạng xem.
- **Lưới:** cột đầu ghim bên trái; bấm ô để sửa theo kiểu cột; phím mũi tên di chuyển, Enter sửa, Esc huỷ, Tab sang ô kế; kéo mép cột đổi độ rộng; chọn nhiều dòng để xoá. Trên 200 dòng lưới cuộn ảo.
- **Kanban:** làn theo lựa chọn của cột nhóm (cột chọn một), thêm làn "Chưa có"; kéo thẻ giữa các làn; mỗi thẻ có menu "Chuyển sang…" cho bàn phím và điện thoại; "+ Thêm" cuối làn tạo dòng có sẵn giá trị làn. Khi dạng xem có sắp xếp, chỉ kéo sang làn khác được.
- **Lọc và sắp xếp** (tối đa 20 điều kiện lọc, 3 cột sắp xếp) áp ngay và **lưu vào dạng xem**; nút "Đặt lại" xuất hiện khi khác bản đã lưu lúc mở trang. Ô **tìm** (tối đa 200 ký tự, không phân biệt dấu và hoa thường) chỉ là trạng thái tạm của người đang xem, không lưu vào dạng xem. "Lọc n dòng này" ở đầu cột là lọc tạm trong phiên, hiện thành chip "Lọc tạm", không đổi dạng xem chung.
- Bảng bên của dòng (mở bằng nút mở rộng hoặc bấm thẻ) có tab **Trường** (mọi cột, tải tệp, xem trước ảnh) và tab **Lịch sử** của dòng.
- Trên điện thoại: lưới đổi thành danh sách thẻ, bấm thẻ mở bảng bên toàn màn hình; kanban cuộn ngang theo làn; lọc và sắp xếp nằm trong tấm kéo từ dưới lên.

## Sửa tay và trùng sửa

Mỗi dòng có revision. Sửa ô gửi kèm revision đã thấy; nếu người hay bot khác vừa sửa dòng đó thì web báo "Dòng vừa được <người> sửa. Đã tải bản mới." và giữ giá trị vừa gõ trong ô để gõ lại. Trang đang mở tự tải lại mỗi 15 giây và khi quay lại tab. Mất mạng thì ô giữ giá trị đang gõ và hiện "Chưa lưu, thử lại".

## Bot đọc và ghi bảng

Bot thấy mọi bảng chưa lưu trữ trong space của nó. Bot gọi cột bằng tên, lựa chọn bằng nhãn, người bằng tên hoặc email của thành viên. Lỗi trả câu rõ (kèm danh sách cột hoặc nhãn hợp lệ) để bot tự sửa. Skill dựng sẵn `bang-du-lieu` dạy bot khi nào dùng bảng thay vì memory, luôn `describe_table` trước khi ghi, ghi gộp nhiều dòng một lần, không bịa giá trị chọn.

| Tool | Loại | Luật duyệt |
|---|---|---|
| `list_tables`, `describe_table`, `query_table`, `get_row` | đọc | Không hỏi |
| `add_rows` (1 đến 50 dòng), `update_row` | ghi | Theo chế độ của bot; có "Luôn cho phép" **theo từng bảng** (nhãn luật "Bảng · <tên bảng>", không áp cho bảng khác) |
| `delete_rows` (1 đến 50 dòng), `create_table`, `change_table_columns` | luôn hỏi | Luôn hiện thẻ duyệt, kể cả chế độ Tự động |

- Thẻ duyệt tóm tắt thay đổi: thêm bao nhiêu dòng vào bảng nào kèm vài dòng xem trước; sửa dòng nào, ô nào cũ sang mới; xoá bao nhiêu dòng và giá trị cột đầu; danh sách cột khi tạo hoặc đổi bảng.
- Kết quả `query_table` và `get_row` làm nhiễm lượt (dữ liệu có thể do khách nhập), nên lệnh ghi ra ngoài sau đó vẫn hỏi theo luật nhiễm hiện có.
- Lượt khách (chăm sóc khách, widget) không có tool bảng. Phiên chạy thử (NC16) chặn 5 tool ghi bảng để chạy thử không làm bẩn dữ liệu thật.
- Cột tệp: bot đưa `{ file_path }` trên máy của bot; mỗi lần gọi tối đa 20 tệp và tổng 50 MB. Đọc dòng trả tên và cỡ tệp, không trả nội dung.
- Mọi lệnh ghi của bot ghi người sửa là bot (có biểu tượng bot trong lịch sử); lượt routine ghi thêm routine gốc.
- Xoá bot không xoá tệp trong ô bảng (tệp được giữ, chỉ bỏ liên kết với bot).

## Nhập và xuất CSV

- **Nhập:** "Tạo bảng từ CSV" ở danh sách bảng hoặc "Nhập CSV" ở menu của bảng. Tệp tối đa 5 MB, tổng tối đa 20.000 dòng (tính cả dòng đã có). UTF-8 (có hoặc không BOM), nếu không phải thì thử Windows-1258. Tự nhận dấu phân cách `,`, `;` hoặc tab; dòng đầu là tên cột; dòng trống bỏ qua.
- "Tạo bảng từ CSV" có xem trước 20 dòng và kiểu đoán cho từng cột (số kiểu Việt Nam như `1.234.567`, `1,5`, `12%`, `₫`; ngày `dd/mm/yyyy`, `yyyy-mm-dd`, `dd-mm-yyyy`; chọn khi ít giá trị khác nhau và lặp lại; còn lại là chữ; không đoán người hay tệp). Mỗi cột chọn kiểu hoặc "Bỏ qua". "Nhập CSV" vào bảng có sẵn không có bảng xem trước: chỉ chọn cột đích, tự khớp theo tên.
- Nhập chạy trong một giao dịch: có dòng lỗi thì không nhập gì và báo tối đa 20 dòng lỗi kèm lý do. Ô không khớp ở cột chọn thì tạo lựa chọn mới.
- **Nhập CSV không kích hoạt routine dòng mới** và không ghi từng dòng vào lịch sử; lịch sử có một mục gộp "Nhập N dòng từ <tên tệp>".
- **Xuất:** theo dạng xem đang mở (lọc, sắp xếp, cột hiện, thứ tự cột), tối đa 20.000 dòng. UTF-8 có BOM, phân cách `,`, ngày `dd/mm/yyyy` (có giờ thì `dd/mm/yyyy HH:mm` theo múi giờ `Asia/Ho_Chi_Minh`), chọn nhiều nối bằng `; `, người là tên, tệp là tên tệp. Tên tệp `<tên bảng>-<yyyy-mm-dd>.csv`.
- Lưu ý khi mở CSV bằng Excel: ô chữ bắt đầu bằng `=`, `+`, `-`, `@` có thể bị Excel hiểu là công thức; bản xuất tự thêm dấu `'` phía trước ô chữ, chọn, người, tệp và tên cột bắt đầu bằng các ký tự này (và tab, xuống dòng CR); ô số không đổi nên số âm vẫn đúng. Dấu `'` hiện ra khi mở bằng Excel, nên chữ nhập lại từ tệp đó sẽ mang dấu này.

## Lịch sử 180 ngày

Mọi thêm, sửa, xoá dòng và đổi cột được ghi (ai, lúc nào, ô nào cũ sang mới). Xem theo từng dòng ở bảng bên, hoặc "Lịch sử bảng" ở menu (lọc theo người hoặc bot). Dòng đã xoá có nút "Khôi phục dòng", tạo lại dòng từ bản trước khi xoá (khôi phục hai lần thì có hai dòng giống nhau). Lịch sử giữ 180 ngày, job dọn hằng đêm xoá phần cũ hơn. Xoá hẳn bảng thì xoá lịch sử của bảng. Tệp của dòng đã xoá được giữ đủ lâu để khôi phục dòng còn mở tệp được.

## Trang App đọc bảng

`publish_app` nhận thêm `data` (tối đa 5 mục): mỗi mục có `name` (`[a-z0-9_]`, tối đa 32), `table`, `columns` (tên cột), tuỳ chọn `filters`, `sort`, `limit` (mặc định 100, tối đa 500).

- **Chỉ đọc, chỉ các cột bot khai báo.** Cột người và cột tệp bị từ chối lúc đăng. Cấu hình lưu theo mã bảng và mã cột nên đổi tên không làm hỏng trang.
- Khi trả trang, máy chủ chạy từng truy vấn rồi chèn `<script type="application/json" id="aris-data">` vào trang; trang đọc bằng `JSON.parse(document.getElementById('aris-data').textContent)`. Mỗi mục có `columns`, `rows`, `total`, `at`. Số giữ số, ngày ISO, chọn là nhãn. Bảng hay cột đã bị xoá thì mục đó trả `{"error":"Bảng không còn"}`; truy vấn quá 2 giây thì trả `{"error":"Quá thời gian"}`. Trang vẫn hiện, nên trang cần kiểm `error` trước khi vẽ. Mỗi lượt trả trang tối đa 5 truy vấn, mỗi truy vấn tối đa 2 giây. Trang có dữ liệu không được cache (`private, no-store`). Trang không có cách nào ghi vào bảng.
- **Cảnh báo công khai:** thẻ duyệt `publish_app` liệt kê bảng, cột và số dòng tối đa mà trang sẽ hiện. Trang đang có link công khai, hoặc bot xin bật link công khai cho trang có dữ liệu, thì thẻ thêm cảnh báo "Trang đang có link công khai: ai có link đều xem được các cột này." `publish_app` có `data` luôn qua thẻ duyệt, kể cả bot ở chế độ Không hỏi hay đã có luật Cho phép; thẻ không mời "Luôn cho phép". Người duyệt cần đọc kỹ danh sách cột trước khi cho phép.

## Routine kích hoạt khi có dòng mới

Routine chọn kiểu "Khi có dòng mới trong bảng" (chọn bảng, tuỳ chọn bộ lọc đơn giản), trên web hoặc qua tool `schedule_create`/`schedule_update` của bot. Dòng mới do web, bot hay API thêm đều kích hoạt; **nhập CSV không kích hoạt**; sửa hay xoá dòng không kích hoạt.

- Bộ phát chạy mỗi 15 giây, kiểm bộ lọc trên dòng hiện tại và gọi routine như webhook. Payload `{ table, rowId, values }` (giá trị theo tên cột) là dữ liệu không tin cậy, lượt chạy bị coi là nhiễm. Dòng bị xoá trước khi xử lý thì bỏ qua.
- **Chống vòng lặp:** dòng do chính routine đó thêm thì không kích hoạt lại chính nó; mỗi routine tối đa **60 lần kích hoạt mỗi giờ** (không tính lượt đã bỏ qua); vượt thì bỏ qua sự kiện, ghi một lượt `skipped` "Quá 60 lần/giờ" mỗi giờ và báo chủ routine một lần.

## Giới hạn

| Mục | Mức |
|---|---|
| Bảng mỗi space (tính cả lưu trữ) | 100 |
| Cột mỗi bảng (tính cả cột đã xoá chưa dọn) | 50 |
| Lựa chọn mỗi cột chọn | 100 |
| Dòng mỗi bảng | 20.000 |
| Kích thước một dòng | 64 KB |
| Tệp mỗi ô, kích thước mỗi tệp | 10 tệp, 10 MB |
| Dòng mỗi lần bot thêm | 50 |
| Dòng mỗi trang truy vấn | 200 (web), 100 (bot) |
| Tên bảng, tên cột, tên dạng xem, mô tả | 64, 48, 40, 500 ký tự |
| Dạng xem mỗi bảng, điều kiện lọc, cột sắp xếp | 20, 20, 3 |
| Lịch sử, sự kiện đã xử lý, cột đã xoá, tệp mồ côi | 180 ngày, 3 ngày, 30 ngày, 7 ngày |

Vượt mức thì máy chủ trả câu tiếng Việt rõ.

## Bảo mật dữ liệu

**Giá trị trong ô không mã hoá.** Chúng lưu dạng JSONB thường trong Postgres và được bảo vệ bằng RLS theo space (giống HTML của trang App), để lọc, sắp xếp, đếm chạy được trên cả bảng. Hệ quả: **ai đọc được bản sao lưu cơ sở dữ liệu thì đọc được toàn bộ nội dung bảng.** Đừng lưu bí mật (mật khẩu, khoá API, số thẻ) vào bảng. Tệp trong ô lưu cùng kho tệp của Aris, cũng không mã hoá theo ô.
