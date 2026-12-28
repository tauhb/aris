/** Số Zalo che giữa để hiện ở dòng kênh: "0912 *** 456". Không lưu số đầy đủ ở đâu cả. */
export function maskPhone(raw: string | null | undefined): string | null {
  let d = (raw ?? '').replace(/\D/g, '')
  if (d.startsWith('84') && d.length >= 11) d = `0${d.slice(2)}`
  if (d.length < 9) return null
  return `${d.slice(0, 4)} *** ${d.slice(-3)}`
}
