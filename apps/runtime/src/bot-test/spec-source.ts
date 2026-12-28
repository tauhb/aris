import { readTestThread, type Db } from '@aris/db'
import type { BotSpec } from '@aris/contracts'
import { personThreadOf, realBot, type SessionKey } from '../session-key.ts'

/** Câu trả cho tool ghi trí nhớ trong phiên chạy thử (đọc vẫn được). */
export const TEST_MEMORY_DENIED = 'Đang chạy thử, không ghi trí nhớ'

type Body = { name: string; description: string; body: string }

/** Phiên chạy thử (NC16): cấu hình lấy từ spec của nháp hoặc của câu thử, không lấy từ dòng bot. */
export type TestSession = { threadId: string; botId: string; purpose: 'draft' | 'run'; spec: BotSpec; skillOverrides: Record<string, Body>; autoDeny: boolean }

/**
 * Tra phiên chạy thử theo khoá phiên `<bot>+<thread>`: thread có dòng bot_test_thread thì là phiên thử. Đệm theo khoá chỉ khi là phiên thử thật (cửa duyệt tra mỗi lời gọi tool);
 * kết quả "không phải phiên thử" không đệm để khoá rác không làm phình bộ nhớ; `drop` khi bot đổi cấu hình hay phiên bị đóng. `db` là db hệ thống (R5).
 */
export class TestSessions {
  private cache = new Map<string, Promise<TestSession | null>>()
  constructor(private o: { db: Db; master: Buffer }) {}

  get(key: SessionKey | string): Promise<TestSession | null> {
    const threadId = personThreadOf(key as SessionKey)
    if (!threadId) return Promise.resolve(null)
    let hit = this.cache.get(key)
    if (!hit) {
      hit = readTestThread(this.o.db, this.o.master, threadId).then((r) => (r && r.botId === realBot(key as SessionKey) ? { threadId, ...r } : null))
      // Lỗi đọc và kết quả null không được đệm: lần sau tra lại.
      const forget = () => { if (this.cache.get(key) === hit) this.cache.delete(key) }
      hit.then((r) => { if (!r) forget() }, forget)
      this.cache.set(key, hit)
    }
    return hit
  }

  drop(key: SessionKey | string): void { this.cache.delete(key) }
}
