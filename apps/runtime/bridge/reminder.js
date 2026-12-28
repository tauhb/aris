// NC17: nhắc lại hướng dẫn khi phiên dài. Đếm số lần gọi model (assistant/message) từ lần nhắc trước, tóm tắt nén gần nhất hay đầu phiên.
// Đếm từ chính log session nên đúng cả khi runner khởi động lại. Tin nhắc nằm ở đuôi lịch sử: phần đầu prompt không đổi, cache vẫn trúng.
export const REMIND_SOURCE = 'aris-remind'

export function remindDue(session, every = 30) {
  let n = 0
  for (let seq = session.seq - 1; seq >= 0; seq--) {
    const ev = session.eventAt(seq)
    if (!ev) continue
    if (ev.type === 'compaction/summary') break
    if (ev.type === 'user/message' && ev.data?.source?.kind === REMIND_SOURCE) break
    if (ev.type === 'assistant/message') n++
    if (n >= every) return true
  }
  return false
}

export function reminderText(instructions, max = 2000) {
  const ins = String(instructions ?? '').trim().slice(0, max)
  return ins
    ? `<system-reminder>Nhắc lại hướng dẫn của bạn:\n${ins}\n\nBám đúng việc người dùng đang giao.</system-reminder>`
    : '<system-reminder>Bám đúng việc người dùng đang giao.</system-reminder>'
}
