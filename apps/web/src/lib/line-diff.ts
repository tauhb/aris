export type DiffLine = { kind: 'same' | 'add' | 'del'; text: string }
/** Dòng đã gộp: khối `same` dài được thay bằng một dấu gộp ghi số dòng. */
export type FoldedLine = DiffLine | { kind: 'fold'; count: number }

/** So hai văn bản theo dòng (LCS). Quá 2.000 dòng mỗi bên thì coi như đổi hết: toàn bộ `del` rồi toàn bộ `add`. */
export function lineDiff(a: string, b: string): DiffLine[] {
  const x = a.split('\n'), y = b.split('\n')
  if (x.length > 2000 || y.length > 2000) return [...x.map((text) => ({ kind: 'del' as const, text })), ...y.map((text) => ({ kind: 'add' as const, text }))]
  const n = x.length, m = y.length
  const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1))
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i]![j] = x[i] === y[j] ? L[i + 1]![j + 1]! + 1 : Math.max(L[i + 1]![j]!, L[i]![j + 1]!)
  const out: DiffLine[] = []
  let i = 0, j = 0
  while (i < n && j < m) {
    if (x[i] === y[j]) { out.push({ kind: 'same', text: x[i]! }); i++; j++ }
    else if (L[i + 1]![j]! >= L[i]![j + 1]!) out.push({ kind: 'del', text: x[i++]! })
    else out.push({ kind: 'add', text: y[j++]! })
  }
  while (i < n) out.push({ kind: 'del', text: x[i++]! })
  while (j < m) out.push({ kind: 'add', text: y[j++]! })
  return out
}

/** Gộp mỗi khối `same` liền nhau dài hơn `max` dòng thành một dấu gộp (cho chế độ "Chỉ hiện chỗ khác"). */
export function foldSame(lines: DiffLine[], max = 6): FoldedLine[] {
  const out: FoldedLine[] = []
  let run: DiffLine[] = []
  const flush = () => { if (run.length > max) out.push({ kind: 'fold', count: run.length }); else out.push(...run); run = [] }
  for (const l of lines) { if (l.kind === 'same') run.push(l); else { flush(); out.push(l) } }
  flush()
  return out
}
