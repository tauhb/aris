// N1: chuỗi chương trình thật: tiến trình sau chết giữa chừng thì không được treo.
import { expect, test } from 'vitest'
import { exec } from '../../src/backup/exec.ts'

test('tiến trình nhận thoát sớm khi còn nhiều dữ liệu: báo lỗi, không treo', async () => {
  await expect(exec([['head', '-c', '50000000', '/dev/zero'], ['sh', '-c', 'head -c 1000 >/dev/null; echo het cho >&2; exit 1']])).rejects.toThrow(/^sh thoát mã 1: het cho/)
}, 8000)
