// Kho toàn văn kết quả tool (NC2 mục D): theo session, 0600, hạn 7 ngày, trần dung lượng mỗi session và cho cả kho.
import { randomBytes } from 'node:crypto'
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const ID = /^[a-z0-9]{8}$/
const newId = () => [...randomBytes(8)].map((b) => 'abcdefghijklmnopqrstuvwxyz0123456789'[b % 36]).join('')
/** Tên thư mục như dsh đặt cho session id (cùng quy tắc `sessionDirName` trong src/session-dirs.ts), để xoá phiên thì xoá luôn kho của phiên. */
export const dirName = (sessionId) => [...String(sessionId)].map((c) => (/[A-Za-z0-9._-]/.test(c) ? c : `~${c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}`)).join('')
const metaOf = (txtPath) => txtPath.replace(/\.txt$/, '.taint')

export function createResultStore(root, { ttlMs = 7 * 86_400_000, maxBytes = 200 * 1024 * 1024, maxTotalBytes = 1024 * 1024 * 1024, now = Date.now } = {}) {
  const dirOf = (sessionId) => join(root, dirName(sessionId))
  const removeEntry = async (path) => { await rm(path, { force: true }); await rm(metaOf(path), { force: true }) }
  async function entries(dir) {
    const names = await readdir(dir).catch(() => [])
    const out = []
    for (const n of names.filter((x) => x.endsWith('.txt'))) {
      const st = await stat(join(dir, n)).catch(() => undefined)
      if (st) out.push({ path: join(dir, n), size: st.size, at: Number(n.split('-')[0]) || st.mtimeMs })
    }
    return out
  }
  return {
    /** `taint`: nguồn nhiễm của lời gọi gốc (nếu có), lưu kèm để đọc lại thì lượt cũng bị đánh dấu nhiễm. */
    async put(sessionId, text, taint) {
      const dir = dirOf(sessionId)
      await mkdir(dir, { recursive: true, mode: 0o700 })
      const id = newId()
      // Tên tệp mang mốc thời gian để dọn theo hạn và theo thứ tự cũ trước, không phụ thuộc mtime của hệ tệp.
      const path = join(dir, `${now()}-${id}.txt`)
      try {
        await writeFile(path, text, { mode: 0o600 })
        if (taint) await writeFile(metaOf(path), String(taint), { mode: 0o600 })
      } catch (e) { await removeEntry(path).catch(() => {}); throw e }
      const own = (e) => e.path === path
      const list = (await entries(dir)).sort((a, b) => a.at - b.at)
      let total = list.reduce((s, e) => s + e.size, 0)
      for (const e of list) { if (total <= maxBytes || own(e)) break; await removeEntry(e.path); total -= e.size }
      // Trần cho cả kho: xoá mục cũ nhất của mọi session cho tới khi vừa.
      const all = []
      for (const d of await readdir(root).catch(() => [])) all.push(...(await entries(join(root, d))))
      let grand = all.reduce((s, e) => s + e.size, 0)
      for (const e of all.sort((a, b) => a.at - b.at)) { if (grand <= maxTotalBytes) break; if (own(e)) continue; await removeEntry(e.path); grand -= e.size }
      return id
    },
    /** `{ text, taint }`, hoặc undefined khi không có (id sai, session khác, hết hạn). Tên tệp lấy từ readdir, không ghép từ đầu vào. */
    async get(sessionId, id) {
      if (!ID.test(String(id))) return undefined
      const dir = dirOf(sessionId)
      const name = (await readdir(dir).catch(() => [])).find((n) => n.endsWith(`-${id}.txt`))
      if (!name) return undefined
      if (now() - Number(name.split('-')[0]) > ttlMs) return undefined
      const text = await readFile(join(dir, name), 'utf8').catch(() => undefined)
      if (text === undefined) return undefined
      const taint = (await readFile(metaOf(join(dir, name)), 'utf8').catch(() => '')) || undefined
      return { text, taint }
    },
    async sweep() {
      for (const d of await readdir(root).catch(() => [])) {
        for (const e of await entries(join(root, d))) if (now() - e.at > ttlMs) await removeEntry(e.path)
      }
    },
  }
}
