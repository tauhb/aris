import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** Kiểm môi trường sớm và gom mọi thư mục tạm của test vào một thư mục riêng, xoá khi chạy xong. */
export default function setup() {
  const major = Number(process.versions.node.split('.')[0])
  if (major !== 24) throw new Error(`Test runtime cần Node 24, đang chạy ${process.version}. Đặt /usr/local/bin lên đầu PATH.`)
  // LibreSSL của macOS đã được kiểm: tls.ts chạy được với cả hai (xem tls.ts), nên không còn đòi OpenSSL 3.
  execFileSync('openssl', ['version'])
  // Thư mục tạm riêng cho cả lượt chạy: test nào quên dọn thì teardown dọn hộ (tiến trình con tạo sau globalSetup kế thừa TMPDIR).
  // Giữ thư mục tạm gốc cho thứ cần sống sau teardown (báo cáo eval mặc định).
  process.env.ARIS_TEST_TMP_ORIGIN = tmpdir()
  const root = mkdtempSync(join(tmpdir(), 'aris-run-'))
  process.env.TMPDIR = root
  return () => { rmSync(root, { recursive: true, force: true }) }
}
