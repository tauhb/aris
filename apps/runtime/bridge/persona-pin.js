// Ghim persona ở phần đầu prompt (NC2 mục C): đổi hướng dẫn hay kết nối không thay phần đầu ngay mà nhắc kèm lượt kế.
const NOTE = 'Hướng dẫn của bạn đã đổi. Bản dưới đây thay bản ở đầu cuộc trò chuyện:'

export function createPersonaPin({ maxTurns = 20 } = {}) {
  const pins = new Map() // key → { head, reminded, stale }
  return {
    head(key, latest) {
      const p = pins.get(key)
      if (!p) { pins.set(key, { head: latest, reminded: latest, stale: 0 }); return latest }
      return p.head
    },
    pending(key, latest) {
      const p = pins.get(key)
      if (!p || p.head === latest || p.reminded === latest) return undefined
      p.reminded = latest
      return `<system-reminder>\n${NOTE}\n\n${latest}\n</system-reminder>`
    },
    turn(key, latest) {
      const p = pins.get(key)
      if (!p) return
      if (p.head === latest) { p.stale = 0; return }
      p.stale += 1
      if (p.stale > maxTurns) pins.delete(key)
    },
    release(key) { pins.delete(key) },
  }
}
