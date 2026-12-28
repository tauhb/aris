// Tên hàm công thức (spec NC24 mục 5). Task 3 (functions.ts) dùng lại danh sách này.

/** Chuẩn hoá tên hàm: NFD, bỏ dấu, đ→d, hoa. Nhận cả NFC lẫn NFD. */
export const foldFn = (s: string): string =>
  s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toUpperCase()

export const FN_GROUPS = {
  logic: ['NẾU', 'VÀ', 'HOẶC', 'KHÔNG', 'RỖNG', 'NẾU_RỖNG', 'CHỌN'],
  number: ['LÀM_TRÒN', 'TUYỆT_ĐỐI', 'NHỎ_NHẤT', 'LỚN_NHẤT', 'SỐ'],
  text: ['GHÉP', 'CẮT', 'TRÁI', 'PHẢI', 'DÀI', 'HOA', 'THƯỜNG', 'THAY', 'CHỨA', 'TÁCH', 'CHỮ'],
  date: ['HÔM_NAY', 'BÂY_GIỜ', 'NGÀY', 'NGÀY_THÊM', 'THÁNG_THÊM', 'SỐ_NGÀY', 'ĐỊNH_DẠNG_NGÀY'],
  money: ['TIỀN'],
  list: ['ĐẾM', 'TỔNG', 'TRUNG_BÌNH', 'LẤY', 'LỌC', 'NỐI'],
} as const

/** Tên hiển thị (có dấu), theo thứ tự nhóm. */
export const FN_NAMES: readonly string[] = Object.values(FN_GROUPS).flat()

const BY_FOLD = new Map<string, string>(FN_NAMES.map((n) => [foldFn(n), n]))

/** `folded` là tên đã qua foldFn. */
export const isKnownFn = (folded: string): boolean => BY_FOLD.has(folded)
export const fnDisplay = (folded: string): string | undefined => BY_FOLD.get(folded)

function dist(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1))
    prev = cur
  }
  return prev[b.length]!
}

/** Hàm gần nhất với tên lạ (đã fold); không đủ gần thì undefined. */
export function suggestFn(folded: string): string | undefined {
  let best: string | undefined
  let bestD = Infinity
  for (const [f, n] of BY_FOLD) {
    const d = dist(folded, f)
    if (d < bestD) { bestD = d; best = n }
  }
  return best !== undefined && bestD <= Math.max(2, Math.floor(folded.length / 3)) ? best : undefined
}
