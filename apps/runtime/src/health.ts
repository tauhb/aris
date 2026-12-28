/** Sức khoẻ của runtime (N1): cơ sở dữ liệu, Docker, và mở được tiến trình runner. Câu trả lời không kèm nội dung lỗi, chỉ ghi log. */
export interface HealthProbes {
  db(): Promise<unknown>
  /** null: không dùng Docker (máy bot dạng process). */
  docker: (() => Promise<boolean>) | null
  runner(): Promise<unknown>
}
export interface Health { ok: boolean; db: boolean; docker: boolean | null; runner: boolean }

export function healthCheck(probes: HealthProbes, timeoutMs = 3000): () => Promise<Health> {
  // Mở thử dsh tốn hàng giây: đã chạy được một lần thì nhớ.
  let runnerOk = false
  const probe = async (name: string, run: () => Promise<unknown>) => {
    let timer: NodeJS.Timeout | undefined
    try {
      const out = await Promise.race([run(), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('quá hạn')), timeoutMs) })])
      return out !== false
    } catch (e) {
      console.error(`[health] ${name}:`, (e as Error).message)
      return false
    } finally { clearTimeout(timer) }
  }
  return async () => {
    const [db, docker, runner] = await Promise.all([
      probe('db', probes.db),
      probes.docker ? probe('docker', probes.docker) : null,
      runnerOk || probe('runner', () => probes.runner().then(() => { runnerOk = true })),
    ])
    return { ok: db && runner && docker !== false, db, docker, runner }
  }
}
