// N1: cờ tạm dừng sau khôi phục chặn lịch routine, webhook và sự kiện dòng bảng.
import { afterEach, expect, test, vi } from 'vitest'
import { Scheduler } from '../src/routines/scheduler.ts'
import { TableRowDispatcher } from '../src/routines/table-rows.ts'

afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers() })
// db nổ khi bị chạm: đang tạm dừng thì không được đọc hay ghi gì.
const untouched = new Proxy({}, { get: () => { throw new Error('không được chạm DB') } }) as never

test('tạm dừng: không bật vòng lịch, webhook bị BACKOFF, không phát sự kiện dòng bảng', async () => {
  vi.stubEnv('ARIS_AUTOMATION_PAUSED', '1')
  vi.useFakeTimers()
  const scheduler = new Scheduler({ db: untouched, projector: { onFinish: () => {} } } as never)
  scheduler.start()
  expect(vi.getTimerCount()).toBe(0)
  await expect(scheduler.fire('r1', 'webhook', '')).rejects.toMatchObject({ code: 'BACKOFF' })
  expect(await new TableRowDispatcher({ db: untouched } as never).tick()).toBe(0)
})
