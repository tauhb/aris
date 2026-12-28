export type TrayItem = { id: 'open' | 'count' | 'update' | 'check' | 'login' | 'quit'; label: string; enabled?: boolean; checked?: boolean } | { id: 'sep' }
export function trayItems(o: { count: number; update: { version: string } | null; openAtLogin: boolean }): TrayItem[] {
  return [
    { id: 'open', label: 'Mở aris' },
    ...(o.count > 0 ? [{ id: 'count', label: `${o.count} việc chờ bạn`, enabled: false } as TrayItem] : []),
    { id: 'sep' },
    o.update ? { id: 'update', label: `Có bản ${o.update.version} — Tải về` } : { id: 'check', label: 'Kiểm tra bản mới' },
    { id: 'login', label: 'Mở aris khi khởi động máy', checked: o.openAtLogin },
    { id: 'sep' },
    { id: 'quit', label: 'Thoát' },
  ]
}
