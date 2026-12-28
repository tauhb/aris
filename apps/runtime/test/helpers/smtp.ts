// NC25b: SMTP giả cho test mailer hệ thống (không gửi thư thật).
import { createServer } from 'node:net'

/** SMTP giả: nhận thư, giữ phần DATA (header + thân) để kiểm Message-ID nodemailer thật đặt vào thư. */
export async function captureSmtp() {
  const got: string[] = []
  const srv = createServer((sock) => {
    sock.write('220 hi\r\n'); let data = false; let buf = ''
    sock.on('data', (b) => {
      buf += b.toString()
      if (data) { const i = buf.indexOf('\r\n.\r\n'); if (i >= 0) { got.push(buf.slice(0, i)); buf = buf.slice(i + 5); data = false; sock.write('250 queued\r\n') } return }
      const lines = buf.split('\r\n'); buf = lines.pop() ?? ''
      for (const l of lines) {
        if (/^(EHLO|HELO)/i.test(l)) sock.write('250-x\r\n250 8BITMIME\r\n')
        else if (/^(MAIL|RCPT)/i.test(l)) sock.write('250 ok\r\n')
        else if (/^DATA/i.test(l)) { sock.write('354 go\r\n'); data = true }
        else if (/^QUIT/i.test(l)) sock.end('221 bye\r\n')
      }
    })
    sock.on('error', () => {})
  })
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r))
  return { got, url: `smtp://127.0.0.1:${(srv.address() as { port: number }).port}`, close: () => new Promise<void>((r) => srv.close(() => r())) }
}
