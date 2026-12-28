import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const api = process.env.ARIS_API_URL ?? 'http://127.0.0.1:3310'
export default defineConfig({
  plugins: [react()],
  server: { port: 5190, proxy: { '/rpc': { target: api, changeOrigin: false }, '/v1': { target: api, changeOrigin: false }, '/api': { target: api, changeOrigin: false, ws: true }, '/hooks': { target: api, changeOrigin: false },
    // NC8b: trang App (/a/<key>/…), thư viện đóng gói, khung xem trước nội bộ.
    '^/a(/|$)': { target: api, changeOrigin: false }, '/a-lib': { target: api, changeOrigin: false }, '/app-preview': { target: api, changeOrigin: false },
    // NC19: biểu mẫu công khai và link tiếp tục của workflow (web không có route nào bắt đầu bằng /f/ hay /w/).
    '^/f/': { target: api, changeOrigin: false }, '^/w/': { target: api, changeOrigin: false },
    // NC23a: trang chỉ đọc /share/<key> lấy dữ liệu ở /public/share/<key> (web không có route nào bắt đầu bằng /public).
    '^/public/': { target: api, changeOrigin: false },
    // Cổng WSS của máy ngoài: lệnh ghép đôi lấy origin của web, nên dev cũng phải chuyển /hand sang API.
    '^/hand(\\?|$)': { target: api, changeOrigin: false, ws: true } } },
})
