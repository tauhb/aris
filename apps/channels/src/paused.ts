// N1: sau khôi phục, không nối kênh nào: không nhận, không gửi. Chỉ giữ /health cho compose; mọi đường khác trả 503.
import { createServer } from 'node:http'

export function servePaused(listen: Array<{ port: number; host: string }>): Promise<never> {
  const servers = listen.map(({ port, host }) => createServer((req, res) => {
    const healthy = req.url === '/health'
    res.writeHead(healthy ? 200 : 503, { 'content-type': 'application/json', ...(healthy ? {} : { 'retry-after': '300' }) })
    res.end(JSON.stringify(healthy ? { ok: true, paused: true } : { message: 'Đang tạm dừng sau khôi phục.' }))
  }).listen(port, host))
  const stop = () => { for (const s of servers) s.close(); process.exit(0) }
  process.once('SIGTERM', stop); process.once('SIGINT', stop)
  console.log('aris channels: TẠM DỪNG sau khôi phục; chạy `arisctl resume` để bật lại')
  return new Promise<never>(() => {})
}
