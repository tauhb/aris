# Aris

## Quy ước đặt tên

- Mọi định danh trong mã phải viết bằng **tiếng Anh**. Quy tắc này áp dụng cho:
  - biến, hàm, class, type, interface, enum;
  - tên tool của bot và tham số tool;
  - key trong object và schema (zod, oRPC);
  - mã lỗi, cổng nhánh workflow, biến workflow;
  - tên bảng và cột Drizzle, tên file migration;
  - tên file và thư mục mã;
  - route API, event, notification type;
  - biến môi trường.
- Không dùng tiếng Việt không dấu cho định danh. Các ví dụ sai: `tim_trong_tri_nho`, `layDanhSach`, `GIAN_DOAN`, `xem_ket_qua`.
- Được viết tiếng Việt (có dấu) ở: văn bản giao diện, câu nhắc gửi model, thông báo lỗi cho người dùng, comment, dữ liệu mẫu trong test, tên hàm công thức (`NẾU`, `TỔNG`, …).
- Slug URL, tham số query và route API dùng tiếng Anh. Đường cũ tiếng Việt tự chuyển hướng (`upgradeLegacyPath` trong `apps/web/src/lib/route.ts`, alias `/w/tiep` và `/public/chia-se` ở API): giữ vĩnh viễn.
- Ngoại lệ đã chốt, giữ tên cũ (không chép theo khi viết mã mới):
  - 29 migration cũ;
  - `APP_CALL_CODES` của `aris-app.js` (đổi khi lên giao thức `v: 2`);
  - id linh vật;
  - thẻ và key tiếng Việt trong câu nhắc gửi model;
  - key người dùng sinh từ nhãn tiếng Việt (`nextKey`);
  - deeplink `aris://ket-noi` mà web còn sinh, tới khi bản desktop nhận `aris://connect` đã phát hành;
  - alias tên tool và tham số cũ (`apps/runtime/bridge/legacy-tools.js`), gỡ từ 2027-02-14;
  - `workflow-legacy.ts` (nâng cấp đồ thị, mã và tệp workflow cũ).
- Chạy `pnpm check:ids` trước khi commit. Không thêm dòng vào `scripts/check-identifiers/allowlist.txt` để lách: đặt tên tiếng Anh.
