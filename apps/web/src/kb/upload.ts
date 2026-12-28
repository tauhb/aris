// NC6: tải tệp lên Kho qua route /api/kb/upload và /api/kb/replace (fetch cùng nguồn, kèm cookie).
export const KB_MAX_BYTES = 10 * 1024 * 1024
async function send(path: string, fd: FormData): Promise<Response> {
  let r: Response
  try { r = await fetch(path, { method: 'POST', body: fd, credentials: 'include' }) } catch (e) {
    // fetch chỉ ném khi không tới được máy chủ (mất mạng, bị chặn): báo câu dễ hiểu thay vì "Failed to fetch".
    if (e instanceof TypeError) throw new Error('Mất kết nối, tải lên chưa xong. Thử lại sau.')
    throw e
  }
  if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as { message?: string }).message ?? 'Tải lên lỗi')
  return r
}
/** Tải một tệp vào bộ; tệp quá 10 MB báo lỗi ngay, không gửi. Lỗi API ném Error với câu của API. */
export async function uploadKbFile(collectionId: string, file: File): Promise<{ id: string }> {
  if (file.size > KB_MAX_BYTES) throw new Error(`${file.name} vượt 10 MB`)
  const fd = new FormData(); fd.set('collectionId', collectionId); fd.set('file', file)
  return (await send('/api/kb/upload', fd)).json() as Promise<{ id: string }>
}
/** Thay tệp gốc của một nguồn rồi nạp lại. */
export async function replaceKbFile(sourceId: string, file: File): Promise<void> {
  if (file.size > KB_MAX_BYTES) throw new Error(`${file.name} vượt 10 MB`)
  const fd = new FormData(); fd.set('sourceId', sourceId); fd.set('file', file)
  await send('/api/kb/replace', fd)
}
