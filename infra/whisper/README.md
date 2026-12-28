# aris-whisper: nghe tin thoại khách (NC4)

Dịch vụ phiên âm tin thoại bằng [whisper.cpp](https://github.com/ggml-org/whisper.cpp) (bản `whisper-server`, kèm ffmpeg tự đổi định dạng). `apps/channels` gọi `POST /inference` (multipart, tiếng Việt), ghi chữ nghe được vào `channel_message.transcript` (mã hoá). Âm thanh và chữ nghe được không rời máy chủ.

## Dựng và chạy

Chưa dựng, chưa chạy thử trong repo này. Các lệnh dưới đây là hướng dẫn cho máy chủ thật.

1. Dựng ảnh: `docker compose build whisper` (từ thư mục gốc repo; `compose.yaml` có dịch vụ `whisper` ở profile `whisper`, mặc định không chạy cùng `tools/stack`).
2. Tải mô hình MỘT LẦN vào volume `aris-whisper-models` (container chạy chỉ đọc, không cần mạng ra ngoài sau bước này):

   ```bash
   docker run --rm -v aris_aris-whisper-models:/models curlimages/curl:8.10.1 \
     -L -o /models/ggml-large-v3-turbo-q5_0.bin \
     https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin
   ```
   (Tên volume có tiền tố `aris_` theo tên project compose; kiểm bằng `docker volume ls`.) Mô hình ~550 MB.
3. Chạy: `docker compose --profile whisper up -d whisper`.
4. Đặt biến cho `apps/channels`:
   - Dev (channels chạy trên máy): `ARIS_WHISPER_URL=http://127.0.0.1:8178` (cổng chỉ loopback). `tools/stack` chuyển nguyên biến môi trường cho channels.
   - Máy chủ thật: bỏ `ports` của dịch vụ, `ARIS_WHISPER_URL=http://aris-whisper:8080` trong mạng nội bộ; không mở cổng ra ngoài.
   - Không đặt biến: tắt nghe, tin thoại giữ chữ "[Tin nhắn thoại]" và tệp âm thanh như cũ.

## Giới hạn

- Hạn 3 phút mỗi tệp (phía channels), tối đa 10 phút âm thanh (`CARE.voiceMaxSeconds`); quá trần thì chuyển người, lý do `error`.
- Mỗi tiến trình channels nghe một tin một lúc; whisper-server xử lý tuần tự.
- Mô hình mặc định `large-v3-turbo-q5_0` ghi trong `CMD` của Dockerfile. Chốt mô hình theo mục dưới.

## Kết quả đo

CHƯA ĐO. Việc đo làm tay trên máy chủ thật, kết quả quyết định mô hình mặc định.

Cách đo: lấy một tệp thoại tiếng Việt mẫu 30 giây (giọng thường, có chút tạp âm), chạy lần lượt với `large-v3-turbo-q5_0` và `base-q5_1` (đổi tên tệp mô hình trong `CMD`), mỗi mô hình 3 lần, ghi thời gian xử lý và lỗi chữ nghe được (so với bản gõ tay).

| Mô hình | Thời gian xử lý (30 giây âm thanh) | Độ chính xác | Ghi chú |
|---|---|---|---|
| large-v3-turbo-q5_0 | chưa đo | chưa đo | |
| base-q5_1 | chưa đo | chưa đo | |

Mô hình mặc định: chưa chốt (tạm dùng `large-v3-turbo-q5_0` theo spec).
