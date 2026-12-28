// NC19: giới hạn số việc chạy song song (bộ quét, khôi phục).
export class Limiter {
  private active = 0
  private queue: Array<() => void> = []
  constructor(private max: number) {}

  async run<T>(f: () => Promise<T>): Promise<T> {
    // Có chỗ thì lấy; hết chỗ thì xếp hàng và nhận suất do người trước chuyển thẳng cho (active không giảm rồi tăng lại, nên run() chen vào giữa không vượt trần).
    if (this.active >= this.max) await new Promise<void>((res) => this.queue.push(res))
    else this.active++
    try { return await f() } finally {
      const next = this.queue.shift()
      if (next) next(); else this.active--
    }
  }
}

/** Chạy f cho từng phần tử, tối đa `max` việc cùng lúc; lỗi của f do f tự xử lý (hàm này không ném). */
export async function forEachLimit<T>(items: T[], max: number, f: (x: T) => Promise<void>): Promise<void> {
  const l = new Limiter(max)
  await Promise.all(items.map((x) => l.run(() => f(x))))
}
