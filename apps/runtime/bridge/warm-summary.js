// Tóm tắt sẵn lúc rảnh (NC2 mục B): ngưỡng và đoạn chat nối lại sau compactNow.
export const WARM_IDLE_MS = 180_000
/** 70% ngưỡng nén của profile (thresholdRatio 0.7, headroomTokens 8192). */
export const warmThreshold = (cw) => Math.floor(0.7 * Math.min(0.7 * cw, cw - 8192))
const TITLE = 'Đoạn hội thoại ngay trước bản tóm tắt (nguyên văn):'

/** Các dòng "Người: …"/"Bot: …" mới nhất, tối đa `maxMessages` tin và `maxChars` ký tự; tin mới nhất quá dài thì giữ phần cuối của nó. */
export function tailTranscript(lines, { maxMessages = 10, maxChars = 32000 } = {}) {
  const picked = []
  let used = 0
  for (const l of lines.slice(-maxMessages).reverse()) {
    if (used + l.length + 1 > maxChars) {
      if (!picked.length) picked.push(l.slice(-maxChars))
      break
    }
    picked.unshift(l)
    used += l.length + 1
  }
  return `${TITLE}\n${picked.join('\n')}`
}

/** Session có event `compaction/summary` từ vị trí `from` trở đi không (bản tóm tắt đã ghi, kể cả khi lời nén sau đó bị huỷ). */
export function summarizedSince(session, from) {
  for (let seq = session.seq - 1; seq >= from; seq--) if (session.eventAt(seq)?.type === 'compaction/summary') return true
  return false
}
