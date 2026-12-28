export interface StartSpec { computerId: string; token: string; hubUrl: string }

/** Nơi máy tính chạy. Docker là mặc định; Process chỉ dùng cho test và dev có chủ ý. */
export interface ComputerProvider {
  readonly name: 'docker' | 'process'
  start(spec: StartSpec): Promise<void>
  stop(computerId: string): Promise<void>
  destroy(computerId: string): Promise<void>
  /** Đổi trần RAM của máy đang chạy (MB). */
  setMemory(computerId: string, mb: number): Promise<void>
  /** Id image máy mới sẽ chạy; null nếu không theo image (Process). */
  currentImageId(): Promise<string | null>
  /** Máy đang có container hoặc tiến trình. */
  running(): Promise<Array<{ computerId: string; imageId: string | null }>>
  /** Dọn tài nguyên mồ côi (Docker: mạng aris-net-* không còn máy). */
  prune?(): Promise<void>
}
