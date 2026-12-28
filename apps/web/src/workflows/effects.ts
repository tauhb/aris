// Danh sách bước "làm thật" cho hộp Chạy thử: bước có tác dụng ngoài, bước gọi kết nối (đọc hay ghi đều chạm dịch vụ thật),
// và bước chạy workflow con (Lặp, Gọi workflow): bản thân chúng không làm gì ra ngoài (R5) nhưng con bên trong có thể làm thật.
import { sideEffectOf, type Step } from '@aris/contracts/workflows'

/** Thử bước này có thể chạy bước làm thật bên trong không: con của Lặp/Gọi workflow, các nhánh của Song song. Web hỏi trước khi thử (R5). */
export const hasInnerEffects = (s: Pick<Step, 'kind'>): boolean => s.kind === 'flow.each' || s.kind === 'flow.call' || s.kind === 'flow.parallel'

export function effectNames(steps: ReadonlyArray<Pick<Step, 'kind' | 'config' | 'name'>>): string[] {
  const out: string[] = []
  for (const s of steps) {
    if (s.kind === 'connector.call') {
      out.push(`${s.name} (${sideEffectOf(s) ? 'ghi thật' : 'đọc dữ liệu thật'} qua kết nối)`)
    } else if (s.kind === 'flow.each') out.push(`${s.name} (chạy thật 3 phần tử đầu qua workflow con)`)
    else if (s.kind === 'flow.call') out.push(`${s.name} (chạy workflow con, bên trong có thể làm thật)`)
    else if (sideEffectOf(s)) out.push(s.name)
  }
  return out
}
