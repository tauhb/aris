/** Tải một tệp chữ về máy bằng Blob và URL tạm, cùng cách downloadMemory. Môi trường không có URL.createObjectURL (test) thì bỏ qua. */
export function downloadText(fileName: string, text: string, type = 'application/json'): void {
  if (typeof URL.createObjectURL !== 'function') return
  const url = URL.createObjectURL(new Blob([text], { type }))
  const a = document.createElement('a'); a.href = url; a.download = fileName; a.click()
  URL.revokeObjectURL(url)
}
