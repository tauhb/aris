/** Giữ một đối tượng sẽ được gán sau. Ai gọi `get()` trước khi gán sẽ chờ đến lúc gán
 *  (dùng cho hub máy: hand trong container đang chạy có thể nối lại trước khi manager tạo xong). */
export class LateBound<T> {
  private value: T | undefined
  private waiters: ((v: T) => void)[] = []
  set(v: T): void {
    this.value = v
    for (const w of this.waiters.splice(0)) w(v)
  }
  get(): Promise<T> {
    if (this.value !== undefined) return Promise.resolve(this.value)
    return new Promise((r) => this.waiters.push(r))
  }
}
