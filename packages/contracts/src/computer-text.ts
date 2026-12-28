/** Câu ngắn tả một thao tác của bot trên máy, cho nhật ký "Aris đang làm gì" và xem lại phiên. */
export function describeEvent(kind: string, data: unknown): { title: string; detail: string } {
  const d = (data ?? {}) as Record<string, any>
  const a = (d.args ?? {}) as Record<string, any>
  switch (d.tool ?? kind) {
    case 'browser_navigate': return { title: 'Mở trang', detail: String(d.url ?? a.url ?? '').replace(/^https?:\/\//, '') }
    case 'browser_snapshot': return { title: 'Đọc trang', detail: String(d.title ?? '') }
    case 'browser_act': {
      const verb: Record<string, string> = { click: 'Bấm', type: a.secret ? 'Gõ bí mật' : 'Gõ', select: 'Chọn', press: 'Nhấn phím', scroll: 'Cuộn trang', back: 'Quay lại', tab: 'Đổi tab' }
      const what = a.action === 'type' ? (a.secret ? '•••' : `"${String(a.text ?? '').slice(0, 60)}"`) : a.action === 'press' ? String(a.key ?? '') : String(a.ref ?? '')
      return { title: verb[a.action] ?? 'Thao tác', detail: [what, d.title].filter(Boolean).join(' · ') }
    }
    case 'computer_observe': return { title: 'Chụp màn hình', detail: 'Ảnh mốc lưu vào phiên' }
    case 'computer_act': return { title: 'Dùng chuột và phím', detail: `${Array.isArray(a.actions) ? a.actions.length : 0} thao tác` }
    case 'open_path': return { title: 'Mở tệp', detail: String(a.path ?? '') }
    case 'launch_app': return { title: 'Mở ứng dụng', detail: String(a.app ?? '') }
    case 'fill_secret': return { title: 'Điền bí mật', detail: `${d.name} (từ kho, không ghi giá trị)` }
    case 'request_takeover': return { title: 'Nhờ người', detail: String(d.reason ?? '') }
    case 'hint': return { title: 'Được chỉ tay', detail: String(d.note ?? '') }
  }
  if (kind === 'fallback') return { title: 'Máy ngoài mất kết nối', detail: `${d.name ?? 'Máy ngoài'} offline, chuyển sang máy sandbox` }
  if (kind === 'approval') {
    const ask = (d.ask ?? {}) as Record<string, any>
    const what = String(ask.command ?? ask.path ?? ask.origin ?? '')
    const verdict: Record<string, string> = { once: 'Cho phép một lần', always: 'Luôn cho phép', deny: 'Từ chối', timeout: 'Hết giờ, coi như từ chối' }
    return { title: verdict[d.decision] ?? 'Duyệt lệnh', detail: what }
  }
  if (kind === 'human') return { title: d.start ? 'Người bắt đầu điều khiển' : d.end ? 'Người trả máy' : 'Người đang điều khiển', detail: d.note ? `Lời nhắn: ${d.note}` : d.expired ? 'Hết 15 phút, máy tự trả cho bot' : '' }
  return { title: 'Thao tác', detail: '' }
}
